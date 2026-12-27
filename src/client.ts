import { siteFetch, issue, route } from "./network.js";
export type Row = Record<string, any>;
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
export function numberId(value: unknown) {
  check(
    /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value)),
    "需要正整数 ID 或分钟数",
  );
  return Number(value);
}
export function address(input: string, allowHttp = false) {
  const url = new URL(input);
  check(
    (url.protocol === "https:" ||
      (url.protocol === "http:" &&
        (allowHttp ||
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    "请使用 HTTPS 站点根地址，内网 HTTP 需明确指定 --allow-http yes",
  );
  return url.href.replace(/\/+$/, "");
}
export function session(value: string) {
  const token =
    value.trim().match(/(?:^|;\s*)zentaosid=([^;]+)/i)?.[1] ?? value.trim();
  check(
    /^[a-zA-Z0-9_.-]+$/.test(token),
    "会话格式错误，请只输入 Token 或 zentaosid",
  );
  return token;
}
export class Client {
  beforeWrite?: () => Promise<void>;
  scope?: { product: string; project: string };
  constructor(
    readonly base: string,
    public token = "",
    private renew?: () => Promise<string>,
  ) {}
  async request(
    path: string,
    method = "GET",
    body?: BodyInit,
    bug?: number | "create" | "my",
  ): Promise<Response> {
    if (method !== "GET" && this.beforeWrite) await this.beforeWrite();
    const headers: Record<string, string> = {};
    if (bug) {
      headers.Cookie = "zentaosid=" + this.token;
      headers.Referer =
        this.base +
        (bug === "my"
          ? "/my.html"
          : bug === "create"
            ? "/index.php?m=bug&f=create"
            : "/index.php?m=bug&f=view&bugID=" + bug);
      headers["X-Requested-With"] = "XMLHttpRequest";
    } else {
      if (this.token) headers.Token = this.token;
      if (body) headers["Content-Type"] = "application/json";
    }
    const res = await siteFetch(this.base + path, {
      method,
      headers,
      body,
      redirect: "error",
    }).catch((e) => {
      const problem = issue(e, !!route(new URL(this.base)).proxy);
      throw Error(problem.code + "：" + problem.fix);
    });
    // Retry only the rejected request, never replay preceding writes.
    if (res.status === 401 && this.renew) {
      await res.body?.cancel();
      const renew = this.renew;
      this.renew = undefined;
      this.token = await renew();
      return this.request(path, method, body, bug);
    }
    check(res.ok, "HTTP " + res.status + "，请核对登录、权限及参数");
    return res;
  }
  async api(path: string, method = "GET", data?: Row): Promise<Row> {
    const res = await this.request(
      "/api.php/v1/" + path,
      method,
      JSON.stringify(data),
    );
    const text = await res.text();
    if (!text.trim() && method !== "GET") return {};
    let obj;
    try {
      obj = JSON.parse(text);
    } catch {
      throw Error("服务未返回 JSON，请检查禅道地址和会话");
    }
    check(
      obj &&
        typeof obj === "object" &&
        !["fail", "error"].includes(obj.status) &&
        obj.result !== "fail" &&
        !obj.error,
      "禅道拒绝请求，请检查登录、权限和字段",
    );
    return obj;
  }
  async modules(id: number) {
    check(
      (await visibleProducts(this)).some((p) => +p.id === id),
      "无权访问该产品",
    );
    const res = await this.request(
      "/index.php?m=tree&f=ajaxGetOptionMenu&rootID=" +
        id +
        "&viewType=bug&returnType=json",
      "GET",
      undefined,
      "create",
    );
    const options = (await res.json()) as Record<string, any>;
    if (Array.isArray(options?.items))
      return options.items.map(
        ({ value, text }: { value: number; name: string; text: string }) => ({
          id: Number(value),
          name: text,
        }),
      );
    check(
      options && Object.values(options).every((v) => typeof v === "string"),
      "模块选项无效",
    );
    return Object.entries(options).map(([id, name]) => ({
      id: Number(id),
      name,
    }));
  }
  async me() {
    const profile = (await this.api("user")).profile;
    check(
      profile?.account && profile.account !== "guest",
      "未登录或会话已过期",
    );
    return {
      account: profile.account,
      realname: profile.realname,
      id: profile.id,
    };
  }
  async get(value: number | string) {
    const id = numberId(value);
    const bug = await this.api("bugs/" + id);
    check(Number(bug.id) === id && bug.status, "无权访问或 Bug 不存在");
    if (this.scope)
      check(
        String(bug.product) === this.scope.product &&
          String(bug.project) === this.scope.project,
        "Bug 不属于当前目录绑定的产品和项目，操作已停止",
      );
    return bug;
  }
  async pages(path: string, key: string, filters: Record<string, string> = {}) {
    const seen = new Map<string, Row>();
    for (let page = 1; page <= 1000; page++) {
      const params = new URLSearchParams({
        ...filters,
        page: String(page),
        limit: "100",
      });
      const data = await this.api(path + "?" + params);
      check(data[key] && typeof data[key] === "object", "缺少列表字段 " + key);
      const rows: Row[] = Object.values(data[key]);
      if (!rows.length) return [...seen.values()];
      const old = seen.size;
      for (const row of rows) seen.set(String(row.id ?? row.account), row);
      if (seen.size >= Number(data.total) || page >= Number(data.pageTotal))
        return [...seen.values()];
      if (old === seen.size) {
        check(!(Number(data.total) > old), "分页重复，未取得完整列表");
        return [...seen.values()];
      }
    }
    throw Error("分页超过限制，请缩小查询范围");
  }
}
// ZenTao 21 may omit shadow products from /products. Project bugs
// expose their IDs, but use different status and assignee representations.
// Use them only for discovery, then read bugs via the normal product API.
export async function visibleProducts(c: Client, projects?: Row[]) {
  const products = [...(await c.pages("products", "products"))];
  const seen = new Set(products.map((p) => numberId(p.id)));
  for (const project of projects ?? (await c.pages("projects", "projects"))) {
    if (String(project.hasProduct) !== "0") continue;
    const bugs = await c.pages(
      "projects/" + numberId(project.id) + "/bugs",
      "bugs",
      { status: "all" },
    );
    for (const bug of bugs) {
      if (!bug.product || bug.product === "0") continue;
      const id = numberId(bug.product);
      if (seen.has(id)) continue;
      seen.add(id);
      const product = await c.api("products/" + id);
      check(+product.id === id, "产品详情与项目 Bug 的产品编号不一致");
      if (+product.shadow === 1 && +product.deleted !== 1)
        products.push(product);
    }
  }
  return products;
}

export async function projectLink(c: Client, product: string, project: string) {
  const rows = await c.pages(
    "products/" + numberId(product) + "/projects",
    "projects",
  );
  check(
    rows.some((r) => +r.id === numberId(project)),
    "产品与项目未关联或不可见，请核对绑定",
  );
}
