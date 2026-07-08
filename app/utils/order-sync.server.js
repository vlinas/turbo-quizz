import db from "../db.server";

// Minimum time between order syncs per shop. The sync is triggered lazily
// from admin page loaders, so this keeps us from hammering the Admin API
// every time a merchant clicks around the dashboard.
export const ORDER_SYNC_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Fetch recent orders from the Shopify Admin API and attribute any that
 * carry a `quizza_session` cart attribute to the matching quiz session.
 *
 * This is the primary attribution path until the app has Protected
 * Customer Data approval for the orders/paid webhook (the webhook handler
 * in webhooks.jsx already supports it for when approval lands).
 *
 * @param {Object} admin - Authenticated admin GraphQL client
 * @param {string} shop - The myshopify domain
 * @returns {Promise<{ordersChecked: number, attributed: number, skipped: number}>}
 */
export async function syncOrdersForShop(admin, shop) {
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const response = await admin.graphql(
    `#graphql
    query getRecentOrders($query: String!) {
      orders(first: 50, query: $query, sortKey: CREATED_AT, reverse: true) {
        edges {
          node {
            id
            name
            createdAt
            totalPriceSet {
              shopMoney {
                amount
                currencyCode
              }
            }
            lineItems(first: 50) {
              edges {
                node {
                  id
                }
              }
            }
            customAttributes {
              key
              value
            }
            customer {
              id
              email
            }
          }
        }
      }
    }`,
    {
      variables: {
        query: `created_at:>='${sevenDaysAgo.toISOString()}'`,
      },
    }
  );

  const data = await response.json();
  const orders = data.data?.orders?.edges || [];

  let attributedCount = 0;
  let skippedCount = 0;

  for (const { node: order } of orders) {
    // Extract numeric order ID from GraphQL ID (gid://shopify/Order/123456)
    const orderIdMatch = order.id.match(/\/Order\/(\d+)/);
    if (!orderIdMatch) continue;

    const orderId = orderIdMatch[1];

    // Look for quiz session ID in custom attributes
    const sessionAttr = order.customAttributes?.find(
      (attr) => attr.key === "quizza_session"
    );

    if (!sessionAttr || !sessionAttr.value) {
      continue;
    }

    // Check if already attributed
    const existing = await db.quizOrderAttribution.findUnique({
      where: {
        order_id_shop: {
          order_id: orderId,
          shop,
        },
      },
    });

    if (existing) {
      skippedCount++;
      continue;
    }

    const sessionId = sessionAttr.value;

    // Find the quiz session — must belong to this shop
    const quizSession = await db.quizSession.findUnique({
      where: {
        session_id: sessionId,
      },
    });

    if (!quizSession || quizSession.shop !== shop) {
      continue;
    }

    const totalPrice = parseFloat(order.totalPriceSet?.shopMoney?.amount || 0);
    const currency = order.totalPriceSet?.shopMoney?.currencyCode || "USD";
    const lineItemsCount = order.lineItems?.edges?.length || 0;

    const customerId = order.customer?.id
      ? order.customer.id.match(/\/Customer\/(\d+)/)?.[1]
      : null;
    const customerEmail = order.customer?.email || null;

    const orderCreatedAt = new Date(order.createdAt);
    const orderDate = new Date(order.createdAt);
    orderDate.setUTCHours(0, 0, 0, 0);

    const orderAttribution = await db.quizOrderAttribution.create({
      data: {
        order_id: orderId,
        order_number: order.name,
        session_id: sessionId,
        quiz_id: quizSession.quiz_id,
        shop,
        customer_id: customerId,
        customer_email: customerEmail,
        total_price: totalPrice,
        currency: currency,
        line_items_count: lineItemsCount,
        order_created_at: orderCreatedAt,
      },
    });

    // Answer-level attributions for per-answer revenue analytics
    // (mirrors the ORDERS_PAID webhook handler)
    const answerSelections = await db.answerSelection.findMany({
      where: {
        session_id: sessionId,
      },
      include: {
        answer: {
          include: {
            question: true,
          },
        },
      },
    });

    if (answerSelections.length > 0) {
      await db.answerOrderAttribution.createMany({
        data: answerSelections.map((selection) => ({
          order_attribution_id: orderAttribution.id,
          answer_id: selection.answer_id,
          question_id: selection.question_id,
          quiz_id: quizSession.quiz_id,
          shop,
          answer_text: selection.answer.answer_text,
          question_text: selection.answer.question.question_text,
          order_id: orderId,
          order_total: totalPrice,
          currency: currency,
          order_date: orderDate,
          selected_at: selection.selected_at,
        })),
        skipDuplicates: true,
      });
    }

    attributedCount++;
  }

  return {
    ordersChecked: orders.length,
    attributed: attributedCount,
    skipped: skippedCount,
  };
}

/**
 * Run syncOrdersForShop at most once per ORDER_SYNC_INTERVAL_MS per shop.
 * Safe to call from any admin loader; returns immediately when the shop
 * was synced recently. The timestamp is claimed up-front so concurrent
 * loaders don't stampede the Admin API.
 */
export async function maybeSyncOrders(admin, shop) {
  const settings = await db.shopSettings.findUnique({
    where: { shop },
    select: { lastOrderSyncAt: true },
  });

  const lastSync = settings?.lastOrderSyncAt;
  if (lastSync && Date.now() - lastSync.getTime() < ORDER_SYNC_INTERVAL_MS) {
    return null;
  }

  // Claim the sync window before doing the work
  await db.shopSettings.upsert({
    where: { shop },
    update: { lastOrderSyncAt: new Date() },
    create: { shop, lastOrderSyncAt: new Date() },
  });

  try {
    const result = await syncOrdersForShop(admin, shop);
    if (result.attributed > 0) {
      console.log(
        `[Order Sync] ${shop}: attributed ${result.attributed} of ${result.ordersChecked} orders`
      );
    }
    return result;
  } catch (error) {
    console.error(`[Order Sync] ${shop}: failed`, error);
    return null;
  }
}
