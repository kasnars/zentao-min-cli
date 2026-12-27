import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { Client, Row, check, numberId } from "./client.js";
const limit = 32 * 1024 * 1024;
const image = /^(png|jpg|jpeg|gif|webp)$/i;
export function history(bug: Row): Row[] {
  check(bug.actions && typeof bug.actions === "object", "缺少历史记录");
  return Object.values(bug.actions);
}
export function files(bug: Row) {
  const entries = new Map<number, Row>();
  for (const item of [bug, ...history(bug)]) {
    for (const f of Object.values<Row>(item.files || {})) {
      if (f?.id)
        entries.set(numberId(f.id), {
          id: Number(f.id),
          title: f.title,
          extension: f.extension,
          action: item === bug ? null : item.id,
        });
    }
    for (const m of String(item.steps || item.comment || "")
      .replaceAll("&amp;", "&")
      .matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) {
      const id = m[1].match(/(?:file-read-|[?&]fileID=|^\{)(\d+)/i)?.[1];
      if (id && !entries.has(+id))
        entries.set(+id, { id: +id, inline: true, extension: "png" });
    }
  }
  return [...entries.values()];
}
export function imageType(data: Buffer) {
  const h = data.subarray(0, 12).toString("hex");
  if (h.startsWith("89504e470d0a1a0a")) return "png";
  if (h.startsWith("ffd8ff")) return "jpg";
  if (h.startsWith("47494638")) return "gif";
  if (h.startsWith("52494646") && h.endsWith("57454250")) return "webp";
}
export async function download(c: Client, bug: Row, id: number) {
  const f = files(bug).find((f) => f.id === id);
  check(f, "附件不属于该 Bug");
  const picture = image.test(f.extension);
  let res = await c.request(
    "/index.php?m=file&f=" + (picture ? "read" : "download") + "&fileID=" + id,
    "GET",
    undefined,
    bug.id,
  );
  // Some PATH_INFO deployments return the HTML homepage with status 200
  // for the query route. Build the alternative locally, never follow img src.
  if (
    picture &&
    res.headers.get("content-type")?.toLowerCase().includes("text/html")
  ) {
    await res.body?.cancel();
    res = await c.request(
      "/file-read-" + numberId(id) + "." + f.extension.toLowerCase(),
      "GET",
      undefined,
      bug.id,
    );
  }
  check(
    res.body &&
      !res.headers.get("content-type")?.toLowerCase().includes("text/html"),
    "附件不可读取",
  );
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const block of res.body) {
    size += block.length;
    check(size <= limit, "附件超过 32 MiB");
    chunks.push(Buffer.from(block));
  }
  const data = Buffer.concat(chunks);
  const kind = imageType(data);
  check(
    size && (picture ? kind : res.headers.has("content-disposition")),
    "未获得有效附件",
  );
  const ext =
    kind ||
    (/^(txt|log|pdf|csv|zip|docx|xlsx|json)$/i.test(f.extension)
      ? f.extension
      : "bin");
  const path = join(await mkdtemp(join(tmpdir(), "zt-")), id + "." + ext);
  await writeFile(path, data, { mode: 0o600, flag: "wx" });
  return { ...f, path, size };
}
// Detect PATH_INFO with a read. Never retry an ambiguous POST on another route.
async function commentPath(c: Client, id: number) {
  const query = "/index.php?m=action&f=comment&objectType=bug&objectID=" + id;
  try {
    const res = await c.request(
      "/bug-view-" + id + ".json",
      "GET",
      undefined,
      id,
    );
    const body = (await res.json()) as Row;
    const data =
      typeof body.data === "string" ? JSON.parse(body.data) : body.data;
    if (body.status === "success" && Number(data?.bug?.id) === id)
      return "/action-comment-bug-" + id + ".json";
  } catch (err) {
    if (
      !(err instanceof SyntaxError) &&
      !(err instanceof Error && /^HTTP (404|405)\b/.test(err.message))
    )
      throw err;
  }
  return query;
}

export async function comment(
  c: Client,
  bug: Row,
  text: string,
  file?: string,
) {
  check(text?.trim(), "需要 --comment");
  const before = history(bug);
  const escaped = text
    .trim()
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const form = new FormData();
  form.set("actioncomment", escaped);
  if (file) {
    const info = await stat(file);
    check(
      info.isFile() && info.size > 0 && info.size <= limit,
      "仅支持 32 MiB 内的非空文件",
    );
    const ext = extname(file).slice(1);
    check(
      /^(png|jpe?g|gif|webp|txt|log|csv|json|pdf|zip|docx|xlsx)$/i.test(ext),
      "不支持该文件类型",
    );
    const bytes = await readFile(file);
    if (image.test(ext)) check(imageType(bytes), "图片格式不正确");
    form.set("files[]", new Blob([new Uint8Array(bytes)]), basename(file));
  }
  const me = await c.me();
  const id = numberId(bug.id);
  const path = await commentPath(c, id);
  const res = await c.request(path, "POST", form, id);
  await res.body?.cancel();
  const after = history(await c.get(bug.id));
  const oldIds = new Set(before.map((a) => String(a.id)));
  const candidates = after.filter(
    (a) =>
      a.action === "commented" &&
      a.id &&
      !oldIds.has(String(a.id)) &&
      [text.trim(), escaped].includes(a.comment) &&
      (a.actor === me.account ||
        a.actor === me.realname ||
        a.actor?.account === me.account),
  );
  const uncertain = "备注未确认，请核对历史再决定是否重试";
  check(candidates.length === 1, uncertain);
  const [entry] = candidates;
  if (typeof entry.actor === "string" && entry.actor !== me.account) {
    const users = await c.pages("users", "users").catch(() => []);
    const matches = users.filter(
      (u) => u.realname === entry.actor || u.account === entry.actor,
    );
    check(matches.length === 1 && matches[0].account === me.account, uncertain);
  }
  if (file) {
    const attached = Object.values<Row>(entry.files || {});
    check(
      attached.some(
        (f) =>
          f.title === basename(file) &&
          (!f.addedBy || f.addedBy === me.account),
      ),
      "备注已写入，附件未确认",
    );
  }
  return entry;
}
export function timeLog(bug: Row) {
  const entries = history(bug).flatMap((a) => {
    const match =
      a.action === "commented" &&
      String(a.comment).match(/^\[zentao-cli:minutes=(\d+)\] ([\s\S]+)/);
    return match
      ? [
          {
            id: a.id,
            actor: a.actor,
            date: a.date,
            minutes: Number(match[1]),
            work: match[2],
          },
        ]
      : [];
  });
  return { entries, totalMinutes: entries.reduce((n, e) => n + e.minutes, 0) };
}
export async function context(c: Client, bug: Row) {
  const result: Row = { bug, time: timeLog(bug), attachments: files(bug) };
  if (+bug.story > 0) {
    try {
      result.story = await c.api("stories/" + numberId(bug.story));
    } catch {
      result.storyError = "需求无法读取";
    }
  }
  let count = 0;
  for (const f of result.attachments) {
    if (!image.test(f.extension)) continue;
    if (++count > 20) {
      f.error = "请用 download 单独下载";
      continue;
    }
    try {
      Object.assign(f, await download(c, bug, f.id));
    } catch {
      f.error = "图片下载失败";
    }
  }
  return result;
}
