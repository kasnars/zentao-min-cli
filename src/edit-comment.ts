import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { check, Client, numberId, Row } from "./client.js";
import { history, imageType } from "./files.js";
import { expectations, revision } from "./guard.js";

function decode(s: string) {
  return s
    .replaceAll("&quot;", '"')
    .replaceAll("&#039;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

// The history panel includes JS callbacks after the actions list. Parse only JSON.
function editable(html: string, bugId: number, id: number) {
  const attr = html.match(/\bzui-create-historyPanel="([^"]+)"/i)?.[1];
  if (!attr) return false;
  const prefix = decode(attr).match(
    /^(\{"objectID":\d+,"objectType":"bug","actions":\[.*?\]),"title":/s,
  );
  if (!prefix) return false;
  const panel = JSON.parse(prefix[1] + "}");
  return (
    +panel.objectID === bugId &&
    panel.actions.some(
      (a: Row) =>
        +a.id === id && a.action === "commented" && a.commentEditable === true,
    )
  );
}
async function requireOwn(c: Client, bug: Row, id: number, me: Row) {
  const latest = history(bug)
    .filter((a) => a.action === "commented")
    .sort((a, b) => numberId(b.id) - numberId(a.id))[0];
  check(
    latest &&
      +latest.id === id &&
      latest.objectType === "bug" &&
      +latest.objectID === +bug.id,
    "只能编辑此 Bug 最后一条本人备注",
  );
  const actor = latest.actor;
  if (typeof actor === "string") {
    check(actor === me.account || actor === me.realname, "不能编辑他人的备注");
    const users = (await c.pages("users", "users")).filter(
      (u) => u.account === actor || u.realname === actor,
    );
    check(
      users.length === 1 &&
        users[0].account === me.account &&
        (users[0].id == null || String(users[0].id) === String(me.id)),
      "备注作者不唯一或无法核实",
    );
  } else
    check(
      actor?.account === me.account &&
        (actor.id == null || +actor.id === +me.id),
      "不能编辑他人的备注",
    );
  return latest;
}
function display(html: string) {
  return decode(html.replace(/<[^>]*>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}
function images(html: string) {
  return [...html.matchAll(/<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi)].map(
    (m) => {
      const id = m[1].match(/(?:file-read-|[?&]fileID=)(\d+)/i)?.[1];
      check(id, "无法安全保留已有图片");
      return numberId(id);
    },
  );
}
export async function editComment(
  c: Client,
  bug: Row,
  o: Record<string, string>,
) {
  const bugId = numberId(bug.id),
    id = numberId(o["comment-id"]);
  const text = o.comment?.trim() || "",
    marker = "{{image}}";
  const remove = o["remove-image"] ? numberId(o["remove-image"]) : undefined;
  check(
    !remove || (!text && !o.file && !o.append && !o["replace-images"]),
    "--remove-image 只能单独使用",
  );
  check(remove || text || o.file, "需要 --comment 或 --file");
  const parts = text.split(marker);
  check(
    parts.length === 1 || (parts.length === 2 && o.file),
    "{{image}} 仅可使用一次，且须提供 --file",
  );
  const me = await c.me();
  check(
    !o["expect-account"] || me.account === o["expect-account"],
    "ACCOUNT_CHANGED：账号变化",
  );
  expectations(bug, o);
  const latest = await requireOwn(c, bug, id, me);
  const checkPage = async () => {
    const page = await (
      await c.request("/bug-view-" + bugId + ".html", "GET", undefined, bugId)
    ).text();
    check(editable(page, bugId, id), "禅道未允许编辑这条备注");
  };
  await checkPage();
  const path = "/action-editComment-" + id + ".html";
  const html = await (await c.request(path, "GET", undefined, bugId)).text();
  const uid = html.match(/name="uid" value="([a-zA-Z0-9_-]+)"/)?.[1];
  const old = html.match(/<article slot="content">([\s\S]*?)<\/article>/)?.[1];
  const root = new URL(c.base).pathname.replace(/\/$/, "");
  check(
    uid &&
      old !== undefined &&
      html.includes('action="' + root + path + '"') &&
      html.includes('name="lastComment"'),
    "未识别禅道编辑表单",
  );
  check(
    display(old) === display(latest.comment) &&
      images(old).join() === images(latest.comment).join(),
    "BUG_STATE_CHANGED：请重新读取评论",
  );
  const upload = "/file-ajaxUpload-" + uid + ".html";
  let file: Blob | undefined, kind;
  if (o.file) {
    check(
      html.includes('upload-url="' + root + upload + '"'),
      "未找到对应图片上传入口",
    );
    const info = await stat(o.file);
    check(
      info.isFile() && info.size > 0 && info.size <= 32 * 1024 * 1024,
      "图片需为 32 MiB 内的非空文件",
    );
    const bytes = await readFile(o.file);
    kind = imageType(bytes);
    check(
      kind &&
        extname(o.file)
          .toLowerCase()
          .slice(1)
          .replace(/^jpeg$/, "jpg") === kind,
      "图片格式或扩展名不正确",
    );
    file = new Blob([new Uint8Array(bytes)], {
      type: "image/" + (kind === "jpg" ? "jpeg" : kind),
    });
  }
  check(
    !o["replace-images"] || (text && o.file && !o.append),
    "--replace-images 需要同时指定新文字和图片，不能与 --append 共用",
  );
  const append = !!o.append || !text;
  const blocks = parts.map((t) =>
    t
      ? "<p>" +
        t
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replace(/\r?\n/g, "<br>") +
        "</p>"
      : "",
  );
  let kept = append ? old : "";
  if (remove) {
    check(images(old).includes(remove), "当前评论中没有该图片");
    kept = old.replace(/<p>\s*<img\b[^>]*>\s*<\/p>|<img\b[^>]*>/gi, (tag) =>
      images(tag).includes(remove) ? "" : tag,
    );
    check(display(kept) || images(kept).length, "不能将评论清空");
  }
  const tail =
    append || o["replace-images"]
      ? ""
      : (old.match(/<img\b[^>]*>/gi) || [])
          .map((img) => "<p>" + img + "</p>")
          .join("");
  const render = (image: string) =>
    kept + blocks[0] + image + (blocks[1] || "") + tail;
  if (o["dry-run"])
    return {
      dryRun: true,
      account: me.account,
      bugId,
      actionId: id,
      revision: revision(bug),
      preview: render(file ? marker : ""),
    };
  const recheck = async () => {
    const current = await c.me();
    check(
      current.account === me.account && +current.id === +me.id,
      "ACCOUNT_CHANGED：登录身份已变化",
    );
    const fresh = await c.get(bugId);
    expectations(fresh, { "expect-version": revision(bug) });
    await requireOwn(c, fresh, id, me);
    await checkPage();
  };
  let image = "";
  if (file) {
    await recheck();
    const form = new FormData();
    form.set("imgFile", file, "comment." + kind);
    const result = (await (
      await c.request(upload, "POST", form, bugId)
    ).json()) as Row;
    const url = result.url;
    check(
      +result.error === 0 &&
        typeof url === "string" &&
        url.startsWith(root + "/") &&
        /^\/file-read-[1-9]\d*\.(png|jpe?g|gif|webp)$/i.test(
          url.slice(root.length),
        ),
      "图片上传未确认，请核对后再操作",
    );
    image = '<p><img src="' + url + '" alt="comment.' + kind + '" /></p>';
  }
  const next = render(image);
  await recheck();
  const form = new FormData();
  form.set("uid", uid);
  form.set("lastComment", next);
  const res = await c.request(path, "POST", form, bugId);
  await res.body?.cancel();
  const after = await c.get(bugId);
  const entry = history(after).find(
    (a) => +a.id === id && a.action === "commented",
  );
  check(
    entry &&
      display(entry.comment) === display(next) &&
      images(entry.comment).join() === images(next).join(),
    "编辑未确认，请先核对原评论，勿重复提交",
  );
  return { id, bugId, comment: entry.comment, revision: revision(after) };
}
