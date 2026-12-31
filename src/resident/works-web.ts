// What the web page asks of the playground's works (/web/works…, routes/works.ts), in one place: each action's input
// is whatever the request held, checked by the service, and its answer goes back as JSON text.
import { WORKS_GUIDE } from "../works-guide";
import type { Draft, WorksService } from "./works-service";

export type WorksInput = Record<string, unknown>;
export type WorksReply = { status: number; text: string };

const reply = (body: object, bad = 400): WorksReply => ({ status: "error" in body && !("code" in body) ? bad : 200, text: JSON.stringify(body) });

export async function worksWeb(works: WorksService, action: string, input: WorksInput): Promise<WorksReply> {
  const { id } = input;
  const plays = () => ({ used: works.playsUsed(), limit: works.playsADay() });
  const list = () => ({ works: works.list(), plays: plays() });
  switch (action) {
    case "GET list": return reply(list());
    case "GET guide": return reply({ guide: WORKS_GUIDE });
    case "GET open": return reply({ ...works.open(id), plays: plays() }, 404);
    case "GET source": {
      const found = works.source(id, input.version === undefined ? undefined : Number(input.version));
      return found ? { status: 200, text: found.source } : reply({ error: "版本不存在" }, 404);
    }
    case "GET versions": return reply({ versions: works.versions(id) });
    case "GET guests": return reply({ guests: await works.guests(id) });
    case "GET notes": return reply({ notes: works.mementos(id) });
    case "POST add": return add(works, input, list);
    case "POST save": return reply(works.save(id, input.rev, input, input.all === true));
    case "POST rename": return reply(works.rename(id, input.name));
    case "POST remove": {
      const removed = await works.remove(id, Array.isArray(input.keep) ? input.keep.map(String) : []);
      return reply("error" in removed ? removed : { ...removed, ...list() });
    }
    case "POST restore": return reply(works.restore(id, Number(input.version), input.saves === true));
    case "POST allow": return reply(works.allow(id, input));
    case "POST event": return reply(await works.event(id, input.event));
    case "POST stop": works.stop(id, input.call, input.run); return reply({ ok: true });
    case "POST play": return reply(await works.play(id, input.call, input.request, input.run));
    case "POST close": return reply(await works.putAway(id, input.note));
    default: return reply({ error: "操作不存在" }, 404);
  }
}

/**
 * A page to keep: its text, or a file that is already here (a reply's, a thread's). When another work has its name,
 * the user says whether this is a new version of it (`replace`) or another one (`fresh`), so nothing is saved yet.
 */
async function add(works: WorksService, input: WorksInput, list: () => object): Promise<WorksReply> {
  let draft: Draft;
  if (typeof input.html === "string") draft = { source: input.html, name: input.name, maker: "user", origin: String(input.origin ?? "").slice(0, 200) };
  else {
    const file = await works.fileSource(input);
    if ("error" in file) return reply(file);
    draft = { source: file.source, name: input.name || file.name, maker: "user", origin: file.origin };
  }
  if (!input.replace && input.fresh !== true) {
    const same = works.sameName(draft);
    if (same) return reply({ same });
  }
  const done = input.replace ? works.update(input.replace, { ...draft, name: "" }) : works.create(draft);
  return reply("error" in done ? done : { ...done, ...list() });
}
