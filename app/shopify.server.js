import "@shopify/shopify-app-remix/adapters/node";
import {
  AppDistribution,
  DeliveryMethod,
  shopifyApp,
  LATEST_API_VERSION,
} from "@shopify/shopify-app-remix/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import { restResources } from "@shopify/shopify-api/rest/admin/2023-10";
import prisma from "./db.server";
import { identifyShopWithMantle } from "./utils/mantle.server";
import { notifyAppInstalled } from "./utils/discord.server";

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: LATEST_API_VERSION,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  isEmbeddedApp: true,
  restResources,
  webhooks: {
    APP_UNINSTALLED: {
      deliveryMethod: DeliveryMethod.Http,
      callbackUrl: "/webhooks",
    },
    // Mandatory GDPR compliance webhooks
    CUSTOMERS_DATA_REQUEST: {
      deliveryMethod: DeliveryMethod.Http,
      callbackUrl: "/webhooks",
    },
    CUSTOMERS_REDACT: {
      deliveryMethod: DeliveryMethod.Http,
      callbackUrl: "/webhooks",
    },
    SHOP_REDACT: {
      deliveryMethod: DeliveryMethod.Http,
      callbackUrl: "/webhooks",
    },
    // Subscription updates for billing
    APP_SUBSCRIPTIONS_UPDATE: {
      deliveryMethod: DeliveryMethod.Http,
      callbackUrl: "/webhooks",
    },
    // Note: ORDERS_PAID and ORDERS_CREATE require protected customer data approval
    // Using API polling instead via /api/sync-orders endpoint
  },
  hooks: {
    afterAuth: async ({ session, admin }) => {
      try {
        console.log('[afterAuth] Registering webhooks for shop:', session.shop);
        const result = await shopify.registerWebhooks({ session });
        console.log('[afterAuth] Webhook registration result:', JSON.stringify(result, null, 2));

        const shopResult = await admin.graphql(
          `#graphql
          query {
            shop {
              id
              name
              email
            }
          }`
        );

        const shopResultData = await shopResult.json();
        const shopData = shopResultData.data?.shop;

        // Identify shop with Mantle for analytics (production only)
        if (shopData) {
          // Extract numeric shop ID from GID (gid://shopify/Shop/12345 -> 12345)
          const shopId = shopData.id?.split('/').pop();

          await identifyShopWithMantle({
            shop: session.shop,
            accessToken: session.accessToken,
            shopId: shopId,
            name: shopData.name,
            email: shopData.email,
            customFields: {
              has_subscription: false,
              subscription_name: 'free',
            },
          });

          // Send Discord notification for app install
          await notifyAppInstalled(session.shop, {
            email: shopData.email,
            name: shopData.name,
          });
        }
      } catch (error) {
        console.error('[afterAuth] Webhook registration failed:', error);
        console.error('[afterAuth] Error details:', error.message, error.stack);
      }
    },
  },
  future: {
    v3_webhookAdminContext: true,
    v3_authenticatePublic: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
});

export default shopify;
export const apiVersion = LATEST_API_VERSION;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
