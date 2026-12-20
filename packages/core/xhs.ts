import { z } from 'zod'

// Hermes、WorkBuddy 和执行器共用同一份响应协议，网页内容和模型都不能提供待发送的文本。
const index = z.int().nonnegative()
export const xhsNotes = z.strictObject({
  notes: z.array(index).max(50),
  keywords: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(120)
        .regex(/^[^\r\n]+$/),
    )
    .max(5)
    .default([]),
})
export const xhsComments = z.strictObject({
  decisions: z.array(z.strictObject({ index, template: index, expand: z.boolean().default(false) })).max(100),
})
