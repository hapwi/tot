import { taskMessage } from "../task-context.ts";

/**
 * The task a message itself names, for older messages that carry a task reference. Opening it
 * resolves to the project thread that owned that work; no live task state is read.
 */
export const messageTaskReference = (text: string) => taskMessage(text).reference;
