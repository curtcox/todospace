// Which queues a caller may work in (PLAN §7): a member's limit and their credential's, met in one
// list. An entry is a queue's name or, from a credential, a prefix ending in "*".

/** A caller's queues in one organization; null for every queue. */
export type QueueLimit = readonly string[] | null;

/** Whether a pattern, exact or a prefix ending in "*", covers a name: the rule DBA grants use for resources. */
export const covers = (pattern: string, name: string): boolean => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

/** Whether the limit allows a queue. */
export const allowsQueue = (limit: QueueLimit, queue: string): boolean => limit === null || limit.some((p) => covers(p, queue));

/** The queues both allow: the member's, which are names, that the credential covers. */
export const bothAllow = (member: QueueLimit, credential: QueueLimit): QueueLimit => (member === null ? credential : member.filter((q) => allowsQueue(credential, q)));
