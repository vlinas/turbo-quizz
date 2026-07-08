import { json } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { syncOrdersForShop } from "../utils/order-sync.server";

/**
 * Manually trigger an order sync for the authenticated shop.
 * The same logic runs automatically (throttled) from the dashboard and
 * analytics loaders via maybeSyncOrders; this endpoint forces a fresh run.
 */
export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);

  try {
    const result = await syncOrdersForShop(admin, session.shop);
    return json({ success: true, ...result });
  } catch (error) {
    console.error("[Order Sync] Error:", error);
    return json(
      {
        success: false,
        error: error.message,
      },
      { status: 500 }
    );
  }
};
