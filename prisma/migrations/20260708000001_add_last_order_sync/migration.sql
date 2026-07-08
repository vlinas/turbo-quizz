-- Track when each shop's orders were last synced for quiz attribution
ALTER TABLE "ShopSettings" ADD COLUMN "lastOrderSyncAt" TIMESTAMP(3);
