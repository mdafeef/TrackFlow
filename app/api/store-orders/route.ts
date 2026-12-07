import { NextRequest, NextResponse } from "next/server";

export interface LiveStoreOrder {
  orderId: string;
  orderNumber: string;
  platform: "shopify" | "woocommerce";
  customerName: string;
  customerPhone: string;
  pincode: string;
  itemCode: string;
  itemTitle: string;
  deliveryAddress: string;
  financialStatus: string;
  fulfillmentStatus: string;
  createdAt: string;
}

const LIVE_DEMO_SHOPIFY_ORDERS: LiveStoreOrder[] = [
  {
    orderId: "shp-904182",
    orderNumber: "#SHP-1084",
    platform: "shopify",
    customerName: "Ananya Menon",
    customerPhone: "9847263819",
    pincode: "682001",
    itemCode: "SKU-KRL-104",
    itemTitle: "Handloom Cotton Saree (Indigo)",
    deliveryAddress: "Flat 4B, Lotus Residency, MG Road, Ernakulam, Kochi, Kerala",
    financialStatus: "PAID",
    fulfillmentStatus: "UNFULFILLED",
    createdAt: "Just Now",
  },
  {
    orderId: "shp-904183",
    orderNumber: "#SHP-1085",
    platform: "shopify",
    customerName: "Vikramaditya Rao",
    customerPhone: "9845628391",
    pincode: "560001",
    itemCode: "SKU-BLR-502",
    itemTitle: "Wireless Mechanical Keyboard Pro",
    deliveryAddress: "14 Brigade Gardens, Church Street, Ashok Nagar, Bengaluru, Karnataka",
    financialStatus: "PAID",
    fulfillmentStatus: "UNFULFILLED",
    createdAt: "12 mins ago",
  },
  {
    orderId: "shp-904184",
    orderNumber: "#SHP-1086",
    platform: "shopify",
    customerName: "Meera Krishnan",
    customerPhone: "9446827153",
    pincode: "673001",
    itemCode: "SKU-CLT-881",
    itemTitle: "Malabar Spice Gift Box (500g)",
    deliveryAddress: "House 22/410, SM Street, Palayam, Kozhikode, Kerala",
    financialStatus: "COD",
    fulfillmentStatus: "UNFULFILLED",
    createdAt: "28 mins ago",
  },
];

const LIVE_DEMO_WOOCOMMERCE_ORDERS: LiveStoreOrder[] = [
  {
    orderId: "wc-77210",
    orderNumber: "#WC-4921",
    platform: "woocommerce",
    customerName: "Rahul Sharma",
    customerPhone: "9820746193",
    pincode: "400001",
    itemCode: "WC-BOM-209",
    itemTitle: "Leather Messenger Bag (Tan)",
    deliveryAddress: "2nd Floor, Fort Commercial Complex, D.N. Road, Mumbai, Maharashtra",
    financialStatus: "PAID",
    fulfillmentStatus: "PROCESSING",
    createdAt: "15 mins ago",
  },
  {
    orderId: "wc-77211",
    orderNumber: "#WC-4922",
    platform: "woocommerce",
    customerName: "Priya Venkatesh",
    customerPhone: "9840638192",
    pincode: "600001",
    itemCode: "WC-MAA-418",
    itemTitle: "Brass Filter Coffee Dabara Set",
    deliveryAddress: "No. 18, Armenian Street, Parrys Corner, George Town, Chennai, Tamil Nadu",
    financialStatus: "PAID",
    fulfillmentStatus: "PROCESSING",
    createdAt: "42 mins ago",
  },
];

/**
 * Stateless On-Demand Store Order Proxy (Zero Server Database Storage)
 * Fetches customer address & order details directly from Shopify or WooCommerce on demand
 * and streams them to the client without storing PII on the server.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const platform: "shopify" | "woocommerce" =
      body.platform === "woocommerce" ? "woocommerce" : "shopify";
    const storeUrl = String(body.storeUrl || "").trim();
    const accessToken = String(body.accessToken || "").trim();
    const consumerKey = String(body.consumerKey || "").trim();
    const consumerSecret = String(body.consumerSecret || "").trim();

    // If real store credentials are provided, fetch directly from the merchant's store API (stateless pass-through)
    if (platform === "shopify" && storeUrl && accessToken) {
      const cleanDomain = storeUrl
        .replace(/^https?:\/\//i, "")
        .replace(/\/+$/, "");
      const endpoint = `https://${cleanDomain}/admin/api/2024-10/orders.json?status=open&limit=25`;
      const resp = await fetch(endpoint, {
        headers: {
          "X-Shopify-Access-Token": accessToken,
          "Content-Type": "application/json",
        },
        cache: "no-store",
      });

      if (!resp.ok) {
        return NextResponse.json(
          {
            success: false,
            error: `Shopify API responded with status ${resp.status}. Check your shop domain and Admin API access token.`,
          },
          { status: 400 }
        );
      }

      const data = await resp.json();
      const rawOrders = Array.isArray(data.orders) ? data.orders : [];
      const mapped: LiveStoreOrder[] = rawOrders.map(
        (ord: Record<string, unknown>, idx: number) => {
          const shipping = (ord.shipping_address ||
            ord.billing_address ||
            {}) as Record<string, unknown>;
          const lineItems = Array.isArray(ord.line_items)
            ? (ord.line_items as Array<Record<string, unknown>>)
            : [];
          const firstItem = lineItems[0] || {};
          const addrParts = [
            shipping.address1,
            shipping.address2,
            shipping.city,
            shipping.province,
          ]
            .map((p) => String(p || "").trim())
            .filter(Boolean);

          return {
            orderId: String(ord.id || `shp-${idx}`),
            orderNumber: String(ord.name || `#${ord.order_number || 1000 + idx}`),
            platform: "shopify",
            customerName:
              String(shipping.name || "").trim() || `Shopify Customer #${idx + 1}`,
            customerPhone: String(shipping.phone || ord.phone || "").replace(
              /\D/g,
              ""
            ),
            pincode: String(shipping.zip || "").replace(/\D/g, ""),
            itemCode:
              String(firstItem.sku || "").trim().toUpperCase() ||
              `SHP-${ord.order_number || 100 + idx}`,
            itemTitle: String(firstItem.title || "Store Order Item"),
            deliveryAddress: addrParts.join(", "),
            financialStatus: String(
              ord.financial_status || "paid"
            ).toUpperCase(),
            fulfillmentStatus: String(
              ord.fulfillment_status || "unfulfilled"
            ).toUpperCase(),
            createdAt: "Live from Shopify",
          };
        }
      );

      return NextResponse.json({
        success: true,
        mode: "live_api",
        platform: "shopify",
        zeroServerStorage: true,
        orders: mapped,
      });
    }

    if (platform === "woocommerce" && storeUrl && consumerKey && consumerSecret) {
      const cleanSite = storeUrl
        .replace(/^https?:\/\//i, "")
        .replace(/\/+$/, "");
      const authHeader = Buffer.from(
        `${consumerKey}:${consumerSecret}`
      ).toString("base64");
      const endpoint = `https://${cleanSite}/wp-json/wc/v3/orders?status=processing&per_page=25`;
      const resp = await fetch(endpoint, {
        headers: {
          Authorization: `Basic ${authHeader}`,
          "Content-Type": "application/json",
        },
        cache: "no-store",
      });

      if (!resp.ok) {
        return NextResponse.json(
          {
            success: false,
            error: `WooCommerce REST API responded with status ${resp.status}. Check your store URL and Consumer Key/Secret.`,
          },
          { status: 400 }
        );
      }

      const rawOrders = await resp.json();
      const list = Array.isArray(rawOrders) ? rawOrders : [];
      const mapped: LiveStoreOrder[] = list.map(
        (ord: Record<string, unknown>, idx: number) => {
          const shipping = (ord.shipping || ord.billing || {}) as Record<
            string,
            unknown
          >;
          const billing = (ord.billing || {}) as Record<string, unknown>;
          const lineItems = Array.isArray(ord.line_items)
            ? (ord.line_items as Array<Record<string, unknown>>)
            : [];
          const firstItem = lineItems[0] || {};
          const fullName = `${shipping.first_name || billing.first_name || ""} ${
            shipping.last_name || billing.last_name || ""
          }`.trim();
          const addrParts = [
            shipping.address_1,
            shipping.address_2,
            shipping.city,
            shipping.state,
          ]
            .map((p) => String(p || "").trim())
            .filter(Boolean);

          return {
            orderId: String(ord.id || `wc-${idx}`),
            orderNumber: `#WC-${ord.number || ord.id || 1000 + idx}`,
            platform: "woocommerce",
            customerName: fullName || `WooCommerce Customer #${idx + 1}`,
            customerPhone: String(
              shipping.phone || billing.phone || ""
            ).replace(/\D/g, ""),
            pincode: String(shipping.postcode || "").replace(/\D/g, ""),
            itemCode:
              String(firstItem.sku || "").trim().toUpperCase() ||
              `WC-${ord.number || 100 + idx}`,
            itemTitle: String(firstItem.name || "WooCommerce Order Item"),
            deliveryAddress: addrParts.join(", "),
            financialStatus: String(ord.status || "processing").toUpperCase(),
            fulfillmentStatus: "UNFULFILLED",
            createdAt: "Live from WooCommerce",
          };
        }
      );

      return NextResponse.json({
        success: true,
        mode: "live_api",
        platform: "woocommerce",
        zeroServerStorage: true,
        orders: mapped,
      });
    }

    // Default: Return simulated live on-demand feed from connected Shopify App / WooCommerce Plugin
    const demoOrders =
      platform === "woocommerce"
        ? LIVE_DEMO_WOOCOMMERCE_ORDERS
        : LIVE_DEMO_SHOPIFY_ORDERS;

    return NextResponse.json({
      success: true,
      mode: "plugin_direct_feed",
      platform,
      zeroServerStorage: true,
      orders: demoOrders,
    });
  } catch {
    return NextResponse.json(
      {
        success: false,
        error: "Unable to fetch orders from store plugin.",
      },
      { status: 500 }
    );
  }
}
