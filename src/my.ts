import { check, Client, numberId, Row } from "./client.js";

const sections = {
  task: "tasks",
  story: "stories",
  requirement: "stories",
  epic: "stories",
  bug: "bugs",
  testcase: "cases",
  testtask: "tasks",
};
type Section = keyof typeof sections;

async function readSection(c: Client, mode: Section) {
  const type = mode === "testcase" ? "assigntome" : "assignedTo";
  const items = new Map<number, Row>();
  let total: number | undefined;
  for (let page = 1; page <= 1000; page++) {
    const path = `/my-work-${mode}-${type}-0-id_desc-0-100-${page}.json`;
    const res = await c.request(path, "GET", undefined, "my");
    let data: Row;
    try {
      const body = (await res.json()) as Row;
      data =
        body.status === "success" && typeof body.data === "string"
          ? JSON.parse(body.data)
          : body.status === "success"
            ? body.data
            : null;
    } catch {
      throw Error(
        `我的地盘 ${mode} 返回非预期数据，请检查登录和禅道 JSON 路由`,
      );
    }
    const pager = data?.pager;
    const rows = data?.[sections[mode]];
    check(
      data?.mode === mode &&
        data.type === type &&
        rows &&
        typeof rows === "object" &&
        +pager?.pageID === page &&
        /^\d+$/.test(String(pager.recTotal)) &&
        /^\d+$/.test(String(pager.pageTotal)),
      `我的地盘 ${mode} 数据或分页无效，请核对权限和禅道版本`,
    );
    total ??= Number(pager.recTotal);
    check(total === Number(pager.recTotal), "待处理数量变化，请重试");
    const before = items.size;
    for (const row of Object.values<Row>(rows)) {
      const id = numberId(row.id);
      const {
        title,
        name,
        status,
        pri,
        deadline,
        product,
        productName,
        project,
        projectName,
        execution,
        confirmed,
        severity,
      } = row;
      items.set(id, {
        category: mode,
        id,
        title: title ?? name,
        status,
        pri,
        deadline,
        product,
        productName,
        project,
        projectName,
        execution,
        confirmed,
        severity,
      });
    }
    if (items.size === total)
      return [...items.values()].sort((a, b) => b.id - a.id);
    check(
      items.size > before && items.size < total && page < +pager.pageTotal,
      `我的地盘 ${mode} 分页不完整，请重试`,
    );
  }
  throw Error("我的地盘分页超过限制");
}

export async function myWork(c: Client, mode?: string) {
  check(
    mode === undefined || Object.hasOwn(sections, mode),
    "未知待处理类别，请查看 zt --help",
  );
  const { account } = await c.me();
  const counts: Record<string, number> = {};
  const items: Row[] = [];
  for (const key of Object.keys(sections) as Section[]) {
    if (mode && key !== mode) continue;
    const rows = await readSection(c, key);
    counts[key] = rows.length;
    items.push(...rows);
  }
  return { account, scope: "my-work", total: items.length, counts, items };
}
