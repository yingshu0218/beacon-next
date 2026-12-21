import { z } from 'zod'

// Hermes、WorkBuddy 和执行器共用同一份响应协议。抖音仍只返回预设法话编号；
// 小红书返回现场生成的简短回复，格式、长度和单行限制由代码校验。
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
export const xhsGeneratedComments = z.strictObject({
  decisions: z
    .array(
      z.strictObject({
        index,
        reply: z.string().trim().min(1).max(300).regex(/^[^\r\n]+$/),
        expand: z.boolean().default(false),
      }),
    )
    .max(100),
})
