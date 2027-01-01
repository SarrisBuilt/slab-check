// The one kind of job: look at a card as it was when the run was asked for, and work out the range.
import { HTTP_PROVIDERS } from './config.mjs';
import { AppError } from './errors.mjs';
import { reconcileEvaluation } from './psa.mjs';

/** Returns what to store. Writing it down is up to the queue, which knows whether the job was stopped meanwhile. */
export const createEvaluate = ({ db, files, routes, vision }) => async ({ job, signal }) => {
  const { ai, card, centering, photos } = JSON.parse(db.get('SELECT snapshot_json FROM evaluations WHERE id = ?', job.target_id).snapshot_json);
  // The settings may have changed while this run was waiting, also over a restart. It was asked for from one provider, one model
  // and one effort, and goes to no other. A run that does not say who it was for is turned away too.
  // Runs from before there were CLI providers have no bin written down, older ones no effort: those get the usual one of their model.
  const changed = () => new AppError(409, 'AI provider settings changed since this evaluation was queued. Start a new evaluation.', 'provider_changed');
  const here = typeof ai?.provider === 'string' ? routes.where(ai.provider) : null, bin = ai?.bin ?? (HTTP_PROVIDERS.includes(ai?.provider) ? '' : undefined);
  if (!here || ai.base_url !== here.base_url || bin !== here.bin || !ai.model) throw changed();
  const route = await routes.pick({ provider: ai.provider, model: ai.model, effort: ai.effort }).catch((e) => { throw ['provider_off', 'bad_model', 'bad_effort'].includes(e.code) ? changed() : e; });
  const seen = await vision.inspect({ route, evaluationId: job.target_id, card, centering, signal, photos: photos.map((p) => ({ ...p, data: files.read(p.file_path).toString('base64') })) });
  return reconcileEvaluation({ vision: seen, centering, photos, isFoil: card.is_foil });
};
