/* xhs-actions.js 的最小类型契约，给 TS 侧的模块和测试用。
 * 动作参数是 JSON 可序列化对象；返回值由动作自己描述，调用方按 ok/code 分支。 */

export interface XhsReplyLocators {
  comment: string;
  icon: { kind: 'css'; value: string };
  count: { kind: 'css'; value: string };
  bar: string;
  editor: string;
  submit: string;
  cancel: string;
}

export type XhsAction = (
  page: unknown,
  params: Record<string, unknown>,
  ctx: unknown,
) => Promise<Record<string, unknown>>;

export const ACTIONS: Record<string, XhsAction>;
export function readMutualList(input:{tab:string;keyword:string;self:string;confirmedEditor?:boolean}): unknown;
export function mutualLogin(expected:string): {code?:'identityUncertain'|'accountMismatch';count:number};
export function commentLogin(target:unknown,self:string,ctx:{task:{spaceId:string};stopped:()=>Promise<boolean>},
  attempts?:number,intervalMs?:number):Promise<{code?:string;count?:number;risk?:string}>;
export function readMutualHome(target:string): unknown;
export function readSearchControl(input?:{keyword?:string;point?:{x:number;y:number};comments?:boolean}): unknown;
export { readSearchControl as readMutualSearch };
export function readMutualChat(input:{target:string;action:string;track?:string;mutual?:boolean;reviewed?:{id:string;text:string;bubble?:boolean}[];point?:{x:number;y:number}}): unknown;
export function commentDmFollowPolicy(profile: unknown): string;
export function commentDmAfterFollowPolicy(profile: unknown): string;
export function waitForSameAccount(target: unknown, self: string, opts?: {attempts?: number; intervalMs?: number}): Promise<boolean>;

interface ReplySnapshot {
  note_id: string;
  note_title: string;
  target: { comment_id: string; user_id: string | null; nickname: string; parent_comment_id: string | null;
    comment_text: string; comment_date_text: string | null };
  replies: { comment_id: string; text: string }[];
}
export function readReplySnapshot(args: { commentId: string; selfUserId: string }): ReplySnapshot | null;
export function newReply(before: ReplySnapshot, after: ReplySnapshot | null, text: string): ReplySnapshot['replies'][number] | null;

export function buildReplyLocators(commentId: string): XhsReplyLocators;

export function replyTargetMatches(label: string, quoted: string, nickname: string, text: string): boolean;
export function waitReplyEditor(page: unknown, expected: {label: string; quoted: string; text: string}): Promise<string>;

export function classifyRisk(input?: Record<string, unknown>): string | null;

export function riskCode(risk: string | null): string | null;
export interface XhsBudgetResult {
  ok: boolean;
  code?: string;
  reason?: string;
}

export function budgetGate(input?: Record<string, unknown>): XhsBudgetResult;

export function budgetSnapshot(input?: Record<string, unknown>): Record<string, number | null>;
