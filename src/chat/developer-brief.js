import { requestWorkflow, withWorkflowContext } from '../hapstack-context.js';
import { createHash } from 'node:crypto';

const bounded = (value, max) => typeof value === 'string' && value.trim() && value.length <= max;
/** Compile a developer brief from related, accepted feedback in this exact turn.
 * This records source identities; it neither dispatches nor grants authority.
 */
export function prepareDeveloperBrief(store, source, input) {
  if (!bounded(input.intendedBehavior, 2400) || !bounded(input.context, 2400)
    || !Array.isArray(input.acceptanceCriteria) || !input.acceptanceCriteria.length || input.acceptanceCriteria.length > 10
    || input.acceptanceCriteria.some(item => !bounded(item, 400))) throw new Error('Provide concise intended behavior, context and 1–10 acceptance criteria.');
  const feedback = store.all('work', 'thread_id=? AND run_id=?', source.thread_id, source.run_id)
    .filter(work => store.get(`provider-input:${work.id}`)?.nativeClient && !store.get(`stop:${work.id}`))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const ids = input.feedbackIds ?? feedback.map(work => work.id);
  if (!Array.isArray(ids) || !ids.length || ids.length > 30 || !ids.includes(source.id) || new Set(ids).size !== ids.length
    || ids.some(id => !feedback.some(work => work.id === id))) throw new Error('Brief feedback must belong to this exact accepted Tot turn, including the current request.');
  const missing = feedback.filter(work => !ids.includes(work.id));
  if (missing.length) throw new Error(`Combine the related feedback before routing. Missing request IDs: ${missing.map(work => work.id).join(', ')}`);
  const content = `Intended behavior\n${input.intendedBehavior.trim()}\n\nRelevant context\n${input.context.trim()}\n\nAcceptance criteria\n${input.acceptanceCriteria.map(item => `- ${item.trim()}`).join('\n')}`;
  const message = withWorkflowContext(content, requestWorkflow(store, source.id));
  const record = { sourceWorkId: source.id, content, runId: source.run_id, feedbackIds: ids, message, fingerprint: createHash('sha256').update(message).digest('hex') };
  store.set(`developer-brief:${source.id}`, record);
  return record;
}
