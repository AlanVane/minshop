import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { getOrderByPublicId } from "../../../../../features/orders/db";
import { createShipment } from "../../../../../features/shipments/db";
import { parseOrderOrLegacyPublicId } from "../../../../../features/ids/publicId";

export const prerender = false;

/**
 * Create one package from selected order-line quantities. The order page owns
 * the form; the allocation rules live in features/shipments/allocation.ts and
 * the conditional inserts in features/shipments/db.ts, so a stale form or a
 * concurrent pack cannot oversubscribe a line.
 */
export const POST: APIRoute = async ({ request, params, redirect, locals }) => {
  const { t } = locals.i18n;
  const publicId = parseOrderOrLegacyPublicId(params.id, "order");
  const order = publicId ? await getOrderByPublicId(env.DB, publicId) : null;
  if (!order) {
    return new Response(t("adminOrders.errors.notFound"), { status: 404 });
  }

  const form = await request.formData();
  const back = redirect(`/admin/orders/${order.public_id}#packages`, 303);
  if (String(form.get("_action")) !== "create_package") return back;

  const requests: { orderItemId: number; quantity: number }[] = [];
  for (const [key, value] of form.entries()) {
    if (!key.startsWith("quantity_")) continue;
    const orderItemId = Number(key.slice("quantity_".length));
    const quantity = Number(String(value));
    if (!Number.isSafeInteger(orderItemId) || orderItemId <= 0) continue;
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    requests.push({ orderItemId, quantity: Math.trunc(quantity) });
  }

  const shipment = await createShipment(env.DB, order.id, requests);
  if (!shipment) {
    return redirect(
      `/admin/orders/${order.public_id}?error=${encodeURIComponent(t("adminOrders.api.packageCreateFailed"))}#packages`,
      303,
    );
  }

  return redirect(
    `/admin/orders/${order.public_id}/shipments/${shipment.public_id}?notice=${encodeURIComponent(t("adminOrders.api.packageCreated"))}`,
    303,
  );
};
