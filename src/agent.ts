import { check, Row } from "./client.js";
import { isAbsolute } from "node:path";

// Keep the selected role explicit even when the directory belongs to another profile.
export function agentArgs(role: string, args: string[]) {
  const [cwd, ...command] = args;
  check(
    cwd && isAbsolute(cwd),
    "INVALID_DIRECTORY：首个参数必须是业务仓库绝对路径",
  );
  check(
    command.length &&
      !command.some((s) => s === "--cwd" || s.startsWith("--cwd=")),
    "INVALID_ARGUMENT：命令缺失或重复指定目录",
  );
  const explicit = command.some(
    (s) => s === "--profile" || s.startsWith("--profile="),
  );
  return [
    "--agent",
    "--cwd",
    cwd,
    ...(explicit ? [] : ["--profile", role]),
    ...command,
  ];
}

export function receipt(
  op: string,
  arg: string,
  requestId: string,
  result: Row,
) {
  const action = ["comment", "edit-comment", "upload", "log-time"].includes(op);
  return {
    op,
    requestId,
    bugId: op === "create" ? Number(result.id) : Number(arg),
    actionId: action ? result.id : undefined,
    replayed: !!result.replayed,
    status: result.status,
    assignedTo: result.assignedTo?.account ?? result.assignedTo,
    revision: result.revision,
    absentFromList: result.absentFromList,
    next: op === "delete" ? "check_list" : "read_summary",
  };
}
export function failure(e: any) {
  const message = typeof e?.message === "string" ? e.message : "命令执行失败";
  const prefix = message.match(/^([A-Z_]+)：/)?.[1];
  const code =
    prefix ??
    (e?.writeUnknown
      ? "WRITE_UNCERTAIN"
      : e?.code?.startsWith("ERR_PARSE_ARGS")
        ? "INVALID_ARGUMENT"
        : e?.code === "ENOENT"
          ? "PATH_NOT_FOUND"
          : /未绑定/.test(message)
            ? "UNBOUND"
            : /请先执行 zt login|HTTP 401|未登录/.test(message)
              ? "LOGIN_REQUIRED"
              : /不属于|绑定不一致|绑定的站点不同/.test(message)
                ? "SCOPE_MISMATCH"
                : e instanceof TypeError
                  ? "NETWORK_OR_INPUT_ERROR"
                  : "COMMAND_FAILED");
  const hints: Record<string, string> = {
    ACCOUNT_CHANGED: "重新运行 doctor 并核对实际账号和 profile",
    BUG_STATE_CHANGED: "重新读取当前状态和版本，再决定是否继续",
    WRITE_BUSY: "有其他写入，先核对历史；持续冲突时运行 doctor",
    DUPLICATE_REVIEW: "核对候选的步骤、需求及版本，不自动新建或重开",
    REQUEST_CONFLICT: "同一请求编号不可更换参数，核对之前的操作",
    PROJECT_AMBIGUOUS: "列出 matches 供用户选择，使用产品和项目编号绑定",
    PROJECT_NOT_FOUND: "运行 workspace discover 核对项目和产品",
    UNBOUND:
      "先用 workspace discover 列出项目，用户选定后 workspace bind --project 项目名",
    SCOPE_MISMATCH: "核对当前产品、项目和目标编号",
    PROXY_PAC: "请求管理员提供静态代理配置，不要自动绕过代理",
    LOGIN_REQUIRED: "核对选定的 profile 并登录",
    INVALID_ARGUMENT: "检查命令及参数",
  };
  const unknown =
    e?.writeUnknown || ["WRITE_UNCERTAIN", "REQUEST_UNCERTAIN"].includes(code);
  return {
    code,
    error:
      e instanceof TypeError && !("code" in e) ? "网络错误或参数无效" : message,
    matches: e?.matches,
    writeState: unknown ? "unknown" : "not_sent",
    hint: unknown
      ? "先查历史及实际结果，禁止换号重试"
      : (hints[code] ?? "核对参数或运行 doctor"),
  };
}
