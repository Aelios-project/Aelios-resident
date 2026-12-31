// An answer that may take a minute or more, such as the trial call when a model is picked. Browsers give up on a
// request that stays silent (Safari after about a minute, by reports), so after `quiet` the reply starts with a space
// every `beat`, which JSON allows before the value. Its status is 200 by then: whoever asked reads `error` in the body.
// One that comes sooner has the status `statusOf` gives it.

const SPACE = new TextEncoder().encode(" ");

export async function slowAnswer(answer: Promise<object>, { quiet = 20_000, beat = 15_000, statusOf = (body: object): number => ("error" in body ? 400 : 200) } = {}): Promise<Response> {
  let waited: ReturnType<typeof setTimeout> | undefined;
  const silence = new Promise<null>((resolve) => { waited = setTimeout(() => resolve(null), quiet); });
  const soon = await Promise.race([answer, silence]).finally(() => clearTimeout(waited));
  if (soon) return Response.json(soon, { status: statusOf(soon) });
  let beats: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(SPACE);
      beats = setInterval(() => controller.enqueue(SPACE), beat);
      answer.catch((error) => ({ error: `请求失败：${String(error).slice(0, 200)}` })).then((late) => {
        if (beats === undefined) return; // The page has gone.
        clearInterval(beats);
        controller.enqueue(new TextEncoder().encode(JSON.stringify(late)));
        controller.close();
      });
    },
    cancel() {
      clearInterval(beats);
      beats = undefined;
    }
  });
  // no-transform: compressing would hold the spaces back.
  return new Response(body, { headers: { "content-type": "application/json", "cache-control": "no-store, no-transform" } });
}
