#!/usr/bin/env python3
"""The WeCom relay for Aelios-resident.

WeCom only takes API calls from the "trusted IPs" of an app, and a Cloudflare Worker has no fixed address. This runs
on a machine that has one and passes the resident's calls on to qyapi.weixin.qq.com, so WeCom sees this machine.

It listens on 127.0.0.1 only. Reach it through a Cloudflare Tunnel (or anything else that ends on this machine).
Every request needs the X-Relay-Key header. It keeps none of the WeCom keys: they stay with the resident.

    GET  /ping            what this relay can do: {"ok": true, "media": {"amr": true, ...}}
    GET|POST /cgi-bin/... passed on to WeCom as it is (status, type and body come back)
    POST /media/<to>      optional, with WECOM_RELAY_MEDIA=1 and ffmpeg: the body converted to amr (a voice
                          message WeCom takes), mp3 (a voice message she sent, to be heard), gif (a video sticker)
                          or png (a still picture)
    GET|POST /messengers/wecom/webhook, /r/<id>/messengers/wecom/webhook
                          optional, with WECOM_RELAY_RESIDENT_URL: WeCom's callbacks, passed on to the resident so
                          that it sees this machine as the caller instead of WeCom's servers. These take no key
                          (WeCom cannot send one); the resident still checks WeCom's signature.

Settings come from the environment (install.sh writes them to /etc/wecom-relay/env):
    WECOM_RELAY_KEY       required, at least 32 characters
    WECOM_RELAY_PORT      default 8787
    WECOM_RELAY_MEDIA     1 to turn the media conversions on
    WECOM_RELAY_FFMPEG    default ffmpeg
    WECOM_RELAY_UPSTREAM  default https://qyapi.weixin.qq.com (tests point it at a fake)
    WECOM_RELAY_RESIDENT_URL  optional, the resident's origin (https://resident.example.com): turns the callback
                          forwarding on; unset, those addresses answer like any other

Only the Python standard library is used. Python 3.8+.
"""

import hmac
import http.client
import json
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qsl, urlsplit

KEY = os.environ.get("WECOM_RELAY_KEY", "").strip()
PORT = int(os.environ.get("WECOM_RELAY_PORT", "8787"))
UPSTREAM = urlsplit(os.environ.get("WECOM_RELAY_UPSTREAM", "https://qyapi.weixin.qq.com").strip())
MEDIA_ON = os.environ.get("WECOM_RELAY_MEDIA", "0").strip() == "1"
FFMPEG = os.environ.get("WECOM_RELAY_FFMPEG", "ffmpeg").strip()
RESIDENT_URL = os.environ.get("WECOM_RELAY_RESIDENT_URL", "").strip()
# Test only: lets the tests point WECOM_RELAY_RESIDENT_URL at a fake on plain http://127.0.0.1.
TEST_ALLOW_PLAIN_HTTP = os.environ.get("WECOM_RELAY_TEST_ALLOW_PLAIN_HTTP", "") == "1"

# WeCom takes files of up to 20 MB; a little more for the multipart around one.
MAX_FORWARD = 25 * 1024 * 1024
MAX_MEDIA = 10 * 1024 * 1024
FFMPEG_SECONDS = 30
# At most two conversions at a time, so a burst cannot take the machine down.
MEDIA_SLOTS = threading.BoundedSemaphore(2)

# ffmpeg arguments after the input, and the type of what comes out.
CONVERSIONS = {
    # WeCom voice messages are AMR-NB, 8 kHz mono, at most 60 seconds.
    "amr": (["-t", "60", "-ac", "1", "-ar", "8000", "-c:a", "libopencore_amrnb", "-b:a", "12.2k", "-f", "amr"], "audio/amr"),
    "mp3": (["-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k", "-f", "mp3"], "audio/mpeg"),
    "gif": (
        [
            "-t", "10", "-an",
            "-vf", "fps=15,scale='min(320,iw)':-2:flags=lanczos,split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128",
            "-loop", "0", "-f", "gif",
        ],
        "image/gif",
    ),
    "png": (["-frames:v", "1", "-an", "-c:v", "png", "-f", "image2pipe"], "image/png"),
}
# WeCom's callbacks, when they are passed on: the same path the resident answers them on, its own or another
# resident's (/r/<id>, the id as src/residents.ts takes it). The resident takes at most 64 KB of them.
INBOUND_PATH = re.compile(r"(?:/r/[a-z][a-z0-9-]{0,23})?/messengers/wecom/webhook")
INBOUND_MAX_BODY = 64 * 1024
INBOUND_MAX_QUERY = 2048
INBOUND_MAX_ANSWER = 256 * 1024
# WeCom gives up on a callback after 5 seconds; the relay answers before that, whatever the caller or the resident
# does: reading the body, waiting for a slot and the resident all come out of these 4.5 seconds, counted from when the
# request came in. The body (a few KB) gets at most 3 of them.
INBOUND_SECONDS = 4.5
INBOUND_BODY_SECONDS = 3.0
# At most 16 callbacks on their way to the resident at a time; a slot is free again only when its call has ended.
INBOUND_SLOTS = threading.BoundedSemaphore(16)
# What every genuine callback carries in its query (src/wecom.ts signedOf, and echostr for the address check).
INBOUND_SIGNED = ("msg_signature", "timestamp", "nonce")
QUERY_CHARS = re.compile(r"[\x21-\x7e]*")
CHUNK_SIZE = re.compile(rb"[0-9a-fA-F]{1,8}")
RESIDENT = None


def resident_origin(value):
    """The resident's origin as (scheme, host, port, netloc), or an error message."""
    if any(ord(c) <= 32 or ord(c) >= 127 for c in value):
        return None, "must be a plain address, without spaces"
    parts = urlsplit(value)
    try:
        port = parts.port
    except ValueError:
        return None, "has a port that is not a number"
    plain = TEST_ALLOW_PLAIN_HTTP and parts.scheme == "http" and parts.hostname in ("127.0.0.1", "localhost")
    if parts.scheme != "https" and not plain:
        return None, "must start with https://"
    if not parts.hostname or "@" in parts.netloc:
        return None, "must be https://<host>, without a user name or password"
    if port is not None and not 1 <= port <= 65535:
        return None, "has a port outside 1-65535"
    if parts.path not in ("", "/") or parts.query or parts.fragment or value.endswith(("?", "#")):
        return None, "must be the resident's origin only, like https://resident.example.com (no path or query)"
    return (parts.scheme, parts.hostname, port, parts.netloc), None


# The encoder each conversion needs.
ENCODERS = {"amr": "libopencore_amrnb", "mp3": "libmp3lame", "gif": "gif", "png": "png"}


def media_abilities():
    """Which conversions this machine can do: none unless they are turned on and ffmpeg is here."""
    if not MEDIA_ON or not shutil.which(FFMPEG):
        return {name: False for name in CONVERSIONS}
    try:
        listed = subprocess.run([FFMPEG, "-hide_banner", "-encoders"], capture_output=True, text=True, timeout=15).stdout
        decoders = subprocess.run([FFMPEG, "-hide_banner", "-decoders"], capture_output=True, text=True, timeout=15).stdout
    except (OSError, subprocess.SubprocessError):
        return {name: False for name in CONVERSIONS}
    abilities = {name: re.search(r"\s%s\s" % re.escape(encoder), listed) is not None for name, encoder in ENCODERS.items()}
    global VP9_ALPHA
    VP9_ALPHA = re.search(r"\slibvpx-vp9\s", decoders) is not None
    return abilities


VP9_ALPHA = False
ABILITIES = {}


def convert(to, data):
    """The body converted, or an error message."""
    args, media_type = CONVERSIONS[to]
    before = []
    # A WebM sticker keeps its see-through background only when libvpx decodes it (the built-in decoder drops it).
    if data[:4] == b"\x1a\x45\xdf\xa3" and VP9_ALPHA:
        before = ["-c:v", "libvpx-vp9"]
    command = [FFMPEG, "-hide_banner", "-loglevel", "error", *before, "-i", "pipe:0", *args, "pipe:1"]
    with MEDIA_SLOTS:
        try:
            done = subprocess.run(command, input=data, capture_output=True, timeout=FFMPEG_SECONDS)
        except subprocess.TimeoutExpired:
            return None, media_type, "ffmpeg took too long"
        except OSError as error:
            return None, media_type, "ffmpeg could not start: %s" % error
    if done.returncode != 0 or not done.stdout:
        return None, media_type, (done.stderr.decode("utf-8", "replace").strip()[-300:] or "ffmpeg failed")
    if len(done.stdout) > MAX_MEDIA:
        return None, media_type, "the result is too large"
    return done.stdout, media_type, None


class Handler(BaseHTTPRequestHandler):
    server_version = "wecom-relay"
    sys_version = ""
    protocol_version = "HTTP/1.1"
    # A connection that sends nothing for a minute is closed.
    timeout = 60

    def log_message(self, format, *args):
        # The address without its query: WeCom's access_token travels in the query.
        sys.stderr.write("%s %s\n" % (self.command, self.path.split("?", 1)[0]))

    def reply(self, status, body=b"", media_type="application/json", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", media_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for name, value in (extra or {}).items():
                self.send_header(name, value)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            # The caller hung up before the answer (WeCom does when its address check takes too long): nothing to send.
            self.close_connection = True
            sys.stderr.write("the caller hung up before the answer\n")

    def allowed(self):
        given = self.headers.get("X-Relay-Key", "")
        return bool(KEY) and hmac.compare_digest(given.encode(), KEY.encode())

    def body(self, limit, deadline=None):
        """The request body (by Content-Length or chunked), or None when it is larger than limit. ValueError when it
        is malformed; with a deadline (time.monotonic()), socket.timeout when it has not all come by then."""
        read, readline = self.rfile.read, self.rfile.readline
        if deadline is not None:
            read, readline = (lambda n: self.read_by(n, deadline)), (lambda n: self.readline_by(n, deadline))
        if "chunked" in self.headers.get("Transfer-Encoding", "").lower():
            parts, size = [], 0
            while True:
                line = readline(1024)
                size_text = line.split(b";", 1)[0].strip()
                if not CHUNK_SIZE.fullmatch(size_text):
                    raise ValueError("bad chunk size")
                length = int(size_text, 16)
                if length == 0:
                    while readline(1024) not in (b"\r\n", b"\n", b""):
                        pass
                    return b"".join(parts)
                if size + length > limit:
                    return None
                chunk = read(length)
                if len(chunk) != length:
                    raise ValueError("body cut short")
                size += length
                parts.append(chunk)
                readline(1024)
        text = (self.headers.get("Content-Length") or "0").strip()
        if not text.isdigit():
            raise ValueError("bad content-length")
        length = int(text)
        if length > limit:
            return None
        return read(length) if length else b""

    def read_by(self, n, deadline):
        """Up to n bytes, each wait on the socket cut to what is left before the deadline."""
        parts, got = [], 0
        while got < n:
            left = deadline - time.monotonic()
            if left <= 0:
                raise socket.timeout("body too slow")
            self.connection.settimeout(left)
            part = self.rfile.read1(n - got)
            if not part:
                break
            parts.append(part)
            got += len(part)
        return b"".join(parts)

    def readline_by(self, limit, deadline):
        """A line of at most limit bytes, by the deadline (byte by byte: these lines are a few bytes long)."""
        line = b""
        while len(line) < limit and not line.endswith(b"\n"):
            part = self.read_by(1, deadline)
            if not part:
                break
            line += part
        return line

    def handle_any(self):
        if RESIDENT and INBOUND_PATH.fullmatch(self.path.split("?", 1)[0]):
            return self.inbound()
        if not self.allowed():
            # Nothing about what is here for anyone without the key.
            self.close_connection = True
            return self.reply(403, {"error": "forbidden"})
        path = self.path.split("?", 1)[0]
        if path == "/ping" and self.command == "GET":
            return self.reply(200, {"ok": True, "media": ABILITIES})
        if path.startswith("/cgi-bin/") and ".." not in path and self.command in ("GET", "POST"):
            return self.forward()
        match = re.fullmatch(r"/media/(amr|mp3|gif|png)", path)
        if match and self.command == "POST":
            return self.media(match.group(1))
        # Whatever body came with it is left unread, so the connection cannot be used again.
        self.close_connection = True
        self.reply(404, {"error": "not found"})

    def forward(self):
        try:
            data = self.body(MAX_FORWARD) if self.command == "POST" else b""
        except ValueError:
            self.close_connection = True
            return self.reply(400, {"error": "bad body"})
        if data is None:
            self.close_connection = True
            return self.reply(413, {"error": "too large"})
        headers = {"Host": UPSTREAM.netloc, "User-Agent": "aelios-resident-wecom-relay", "Accept-Encoding": "identity"}
        if self.headers.get("Content-Type"):
            headers["Content-Type"] = self.headers["Content-Type"]
        if self.command == "POST":
            headers["Content-Length"] = str(len(data))
        if UPSTREAM.scheme == "https":
            connection = http.client.HTTPSConnection(UPSTREAM.hostname, UPSTREAM.port or 443, timeout=30, context=ssl.create_default_context())
        else:
            connection = http.client.HTTPConnection(UPSTREAM.hostname, UPSTREAM.port or 80, timeout=30)
        try:
            connection.request(self.command, self.path, body=data if self.command == "POST" else None, headers=headers)
            answer = connection.getresponse()
            returned = answer.read(MAX_FORWARD + 1)
        except (OSError, http.client.HTTPException) as error:
            return self.reply(502, {"error": "WeCom could not be reached: %s" % error})
        finally:
            connection.close()
        if len(returned) > MAX_FORWARD:
            return self.reply(502, {"error": "WeCom's answer is too large"})
        extra = {}
        if answer.getheader("Content-Disposition"):
            extra["Content-Disposition"] = answer.getheader("Content-Disposition")
        self.reply(answer.status, returned, answer.getheader("Content-Type") or "application/octet-stream", extra)

    def inbound(self):
        """A WeCom callback, passed on to the resident with nothing of the caller's but the query and the body."""
        started = time.monotonic()
        deadline = started + INBOUND_SECONDS
        if self.command not in ("GET", "POST"):
            self.close_connection = True
            return self.reply(405, {"error": "method not allowed"}, extra={"Allow": "GET, POST"})
        path, _, query = self.path.partition("?")
        if len(query) > INBOUND_MAX_QUERY:
            self.close_connection = True
            return self.reply(414, {"error": "query too long"})
        if not QUERY_CHARS.fullmatch(query):
            self.close_connection = True
            return self.reply(400, {"error": "bad query"})
        params = {}
        for name, value in parse_qsl(query, keep_blank_values=True):
            params.setdefault(name, value)
        needed = INBOUND_SIGNED + (("echostr",) if self.command == "GET" else ())
        if not all(params.get(name) for name in needed):
            self.close_connection = True
            return self.reply(400, {"error": "not a WeCom callback"})
        data = b""
        if self.command == "GET":
            if self.headers.get("Transfer-Encoding") or (self.headers.get("Content-Length") or "0").strip() != "0":
                self.close_connection = True
                return self.reply(400, {"error": "a GET takes no body"})
        else:
            try:
                data = self.body(INBOUND_MAX_BODY, min(deadline, started + INBOUND_BODY_SECONDS))
            except socket.timeout:
                self.close_connection = True
                return self.reply(408, {"error": "the body took too long"})
            except (ValueError, OSError):
                self.close_connection = True
                return self.reply(400, {"error": "bad body"})
            finally:
                self.connection.settimeout(self.timeout)
            if data is None:
                self.close_connection = True
                return self.reply(413, {"error": "too large"})
        left = deadline - time.monotonic()
        if left <= 0 or not INBOUND_SLOTS.acquire(timeout=min(1.0, left)):
            return self.reply(503, {"error": "busy"})
        # The slot goes back when the call to the resident really ends (forward_inbound sees to it).
        status, body, media_type = forward_inbound(self.command, path + ("?" + query if query else ""), data, deadline)
        self.reply(status, body, media_type)

    def media(self, to):
        if not ABILITIES.get(to):
            self.close_connection = True
            return self.reply(501, {"error": "this relay does not convert to %s (install it with --media)" % to})
        try:
            data = self.body(MAX_MEDIA)
        except ValueError:
            self.close_connection = True
            return self.reply(400, {"error": "bad body"})
        if data is None:
            self.close_connection = True
            return self.reply(413, {"error": "too large"})
        if not data:
            return self.reply(400, {"error": "empty body"})
        out, media_type, error = convert(to, data)
        if error:
            return self.reply(422, {"error": error})
        self.reply(200, out, media_type)

    do_GET = handle_any
    do_POST = handle_any

    def do_PUT(self):
        self.handle_any()

    do_DELETE = do_PUT
    do_PATCH = do_PUT
    do_HEAD = do_PUT


def forward_inbound(method, target, data, deadline):
    """(status, body, type) from the resident, or a 502 or 504 of the relay's own by the deadline. Called holding an
    INBOUND_SLOTS slot, which is given back when the call has ended, also when the answer has gone back without it."""
    scheme, host, port, netloc = RESIDENT
    left = max(0.1, deadline - time.monotonic())
    outcome = {}
    connection = None
    try:
        # Built from nothing: none of the caller's headers (its address, country, cookies, type) go on.
        if scheme == "https":
            connection = http.client.HTTPSConnection(host, port or 443, timeout=left, context=ssl.create_default_context())
        else:
            connection = http.client.HTTPConnection(host, port or 80, timeout=left)
    except Exception:
        INBOUND_SLOTS.release()
        return 502, {"error": "the resident could not be reached"}, "application/json"

    def run():
        try:
            connection.putrequest(method, target, skip_host=True, skip_accept_encoding=True)
            connection.putheader("Host", netloc)
            connection.putheader("User-Agent", "aelios-resident-wecom-relay")
            if method == "POST":
                connection.putheader("Content-Type", "text/xml")
                connection.putheader("Content-Length", str(len(data)))
            connection.endheaders(data if method == "POST" else None)
            answer = connection.getresponse()
            body = answer.read(INBOUND_MAX_ANSWER + 1)
            outcome["answer"] = (answer.status, body, answer.getheader("Content-Type") or "text/plain; charset=utf-8")
        except socket.timeout:
            outcome["error"] = (504, "the resident did not answer in time")
        except (OSError, http.client.HTTPException) as error:
            outcome["error"] = (502, "the resident could not be reached: %s" % error.__class__.__name__)
        except Exception as error:
            outcome["error"] = (502, "the call to the resident failed: %s" % error.__class__.__name__)
        finally:
            try:
                connection.close()
            except Exception:
                pass
            INBOUND_SLOTS.release()

    worker = threading.Thread(target=run, daemon=True)
    try:
        worker.start()
    except Exception:
        INBOUND_SLOTS.release()
        return 502, {"error": "the relay is out of threads"}, "application/json"
    worker.join(max(0.0, deadline - time.monotonic()))
    if worker.is_alive():
        # Whatever it is waiting on gives up now; the thread ends by itself and gives the slot back then.
        try:
            if connection.sock:
                connection.sock.shutdown(socket.SHUT_RDWR)
        except Exception:
            pass
        return 504, {"error": "the resident did not answer in time"}, "application/json"
    if "answer" not in outcome:
        status, message = outcome.get("error", (502, "the call to the resident failed"))
        return status, {"error": message}, "application/json"
    status, body, media_type = outcome["answer"]
    if len(body) > INBOUND_MAX_ANSWER:
        return 502, {"error": "the resident's answer is too large"}, "application/json"
    return status, body, media_type


def main():
    global ABILITIES, RESIDENT
    if len(KEY) < 32:
        sys.exit("WECOM_RELAY_KEY must be set, at least 32 characters (install.sh makes one)")
    if RESIDENT_URL:
        RESIDENT, problem = resident_origin(RESIDENT_URL)
        if problem:
            sys.exit("WECOM_RELAY_RESIDENT_URL %s" % problem)
    ABILITIES = media_abilities()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    on = [name for name, can in ABILITIES.items() if can]
    inbound = ", WeCom callbacks passed on to %s" % RESIDENT[3] if RESIDENT else ""
    sys.stderr.write("wecom-relay on 127.0.0.1:%d, media: %s%s\n" % (PORT, ", ".join(on) if on else "off", inbound))
    server.serve_forever()


if __name__ == "__main__":
    main()
