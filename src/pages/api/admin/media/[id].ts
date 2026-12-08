import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
  getMediaByPublicId,
  deleteMediaRecord,
  trashMedia,
  restoreMedia,
} from '../../../../features/media/db';
import { mediaUsage, describeUsage } from '../../../../features/media/usage';
import { getStorage } from '../../../../features/storage';
import { parsePublicId } from '../../../../features/ids/publicId';

export const prerender = false;

// POST /api/admin/media/:id with `_action=trash|restore|delete`.
// :id is the med_ public ID; numeric row ids are not accepted.
// This is the ONLY place an object leaves storage, and only for a trashed,
// unreferenced row.
export const POST: APIRoute = async ({ request, params, redirect }) => {
  const publicId = parsePublicId(params.id, 'media');
  if (!publicId) return new Response('Invalid id', { status: 400 });

  const form = await request.formData();
  const action = String(form.get('_action') ?? '');
  const wantsJson = request.headers.get('accept')?.includes('application/json');

  const media = await getMediaByPublicId(env.DB, publicId);
  if (!media) return new Response('Not found', { status: 404 });
  const id = media.id;

  const fail = (message: string, status = 409) =>
    wantsJson
      ? new Response(JSON.stringify({ error: message }), {
          status,
          headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' },
        })
      : redirect(`/admin/media?error=${encodeURIComponent(message)}`, 303);

  if (action === 'trash' || action === 'restore') {
    const changed = action === 'trash' ? await trashMedia(env.DB, id) : await restoreMedia(env.DB, id);
    if (!changed) {
      return fail(
        action === 'trash' ? 'That file is already in the trash.' : 'That file is not in the trash.',
      );
    }
    return wantsJson
      ? new Response(JSON.stringify({ [action]: publicId }), {
          headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' },
        })
      : redirect(action === 'trash' ? '/admin/media' : '/admin/media?view=trash', 303);
  }

  if (action !== 'delete') return new Response('Unknown action', { status: 400 });
  if (!media.trashed_at) {
    return fail('Move this file to the trash before deleting it permanently.');
  }

  // One guarded statement: it deletes only while the row is trashed and nothing
  // references it, so there is no window between checking and deleting. A null
  // result means it refused — resolve usage afterwards purely to explain why.
  const deletedKey = await deleteMediaRecord(env.DB, id);
  if (!deletedKey) {
    const usage = await mediaUsage(env.DB, id);
    return fail(`Still used by ${describeUsage(usage)}. Remove it there first.`);
  }

  // Row first, object second. A failed object delete leaves an invisible orphan;
  // the reverse order would leave a live row pointing at a missing file, which
  // shows as a broken image everywhere it was used.
  try {
    await getStorage().delete(deletedKey);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'media_object_delete_failed',
        mediaId: id,
        key: deletedKey,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  return wantsJson
    ? new Response(JSON.stringify({ deleted: publicId }), {
        headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' },
      })
    : redirect('/admin/media?view=trash', 303);
};
