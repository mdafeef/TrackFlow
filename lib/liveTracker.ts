import { randomBytes } from "crypto";
import { io } from "socket.io-client";
import { CourierConfig } from "./couriers";
import { TrackingResult, TrackingActivity, RouteMilestone } from "@/app/api/track/route";

function formatDate(dateString?: string): string {
  if (!dateString) return "N/A";
  try {
    const d = new Date(dateString);
    if (isNaN(d.getTime())) return dateString;
    return d.toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return dateString;
  }
}

function formatArticleType(art?: string): string {
  if (!art || art === "UNKNOWN") return "Standard Express Parcel";
  return art
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace("Sp ", "Speed Post ")
    .replace("Doc", "Document");
}

function mapStatusToStage(statusStr?: string, eventStr?: string): "booked" | "dispatched" | "in_transit" | "out_for_delivery" | "delivered" {
  const combined = `${statusStr || ""} ${eventStr || ""}`.toLowerCase();
  if (combined.includes("deliver") && !combined.includes("out for") && !combined.includes("scheduled")) {
    return "delivered";
  }
  if (combined.includes("out for delivery") || combined.includes("scheduled for delivery")) {
    return "out_for_delivery";
  }
  if (
    combined.includes("dispatched") ||
    combined.includes("bagged") ||
    combined.includes("in transit") ||
    combined.includes("received") ||
    combined.includes("processing") ||
    combined.includes("transit") ||
    combined.includes("hub")
  ) {
    return "in_transit";
  }
  if (combined.includes("booked") || combined.includes("pickup") || combined.includes("created")) {
    return "booked";
  }
  return "in_transit";
}

export function normalizeLiveTrackingData(
  raw: any,
  trackingNumber: string,
  courier: CourierConfig
): TrackingResult {
  const data = raw?.data || {};
  const booking = data.booking_details || {};
  const details: any[] = Array.isArray(data.tracking_details) ? data.tracking_details : [];

  // Determine overall status
  const rawStatus = (data.del_status || data.overall_status || data.overall_state || "").toLowerCase();
  let overallStage: "booked" | "dispatched" | "in_transit" | "out_for_delivery" | "delivered" = "in_transit";
  let variant: "delivered" | "in-transit" | "out-for-delivery" | "pending" = "in-transit";

  if (rawStatus.includes("deliver") && !rawStatus.includes("out")) {
    overallStage = "delivered";
    variant = "delivered";
  } else if (rawStatus.includes("out for delivery") || details[0]?.status === "out_for_delivery") {
    overallStage = "out_for_delivery";
    variant = "out-for-delivery";
  } else if (rawStatus.includes("booked") || details.length <= 1) {
    overallStage = "booked";
    variant = "pending";
  } else {
    overallStage = "in_transit";
    variant = "in-transit";
  }

  // Determine primary status phrase
  let phrase = data.status_ui?.phrase || data.del_status || details[0]?.event || "Shipment in Transit";
  phrase = phrase.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase());

  // Format activities
  const activities: TrackingActivity[] = details.map((d: any, idx: number) => {
    let dateStr = "Recent";
    let timeStr = d.time || "";

    if (d.date) {
      try {
        const parsed = new Date(d.date);
        if (!isNaN(parsed.getTime())) {
          dateStr = parsed.toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric",
          });
          if (!timeStr) {
            timeStr = parsed.toLocaleTimeString("en-IN", {
              hour: "2-digit",
              minute: "2-digit",
              hour12: true,
            });
          }
        }
      } catch {
        dateStr = d.date;
      }
    }

    const rawOffice = d.office && String(d.office).trim().toLowerCase() !== "null" ? String(d.office).trim() : "";
    const rawDestCity = booking.destination_city && String(booking.destination_city).trim().toLowerCase() !== "null" ? String(booking.destination_city).trim() : "";
    const facility = rawOffice || rawDestCity || "Transit Hub";
    const statusText = d.event || d.remarks || d.status || "Checkpoint Scanned";
    const stage = mapStatusToStage(d.status, d.event);

    return {
      id: `act-${idx}`,
      date: dateStr,
      time: timeStr,
      facility,
      statusText: statusText.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase()),
      stage,
      details: d.remarks && d.remarks !== d.event ? d.remarks : undefined,
    };
  });

  const cleanField = (val?: string | null) => {
    if (!val) return "";
    const trimmed = String(val).trim();
    return trimmed.toLowerCase() === "null" ? "" : trimmed;
  };

  // Build clean locations
  const originCity =
    cleanField(booking.origin_city) ||
    cleanField(booking.booked_at) ||
    cleanField(booking.booking_office_name);
  const originPinVal = cleanField(booking.origin_pincode) || cleanField(booking.booking_pin);
  const originPin = originPinVal ? ` (${originPinVal})` : "";
  const originStr = originCity ? `${originCity}${originPin}` : "";

  const destCity =
    cleanField(booking.destination_office_name) ||
    cleanField(booking.destination_city) ||
    cleanField(booking.delivery_location);
  const destPinVal = cleanField(booking.destination_pincode);
  const destPin = destPinVal ? ` (${destPinVal})` : "";
  const destStr = destCity ? `${destCity}${destPin}` : "";

  // Build Route Milestones
  const routeMilestones: RouteMilestone[] = [];
  if (originCity) {
    routeMilestones.push({
      id: "m-origin",
      name: originCity,
      city: originStr,
      role: "origin",
      status: "completed",
      timestamp: formatDate(booking.booked_on || booking.booking_date),
    });
  }

  // Extract unique intermediate facilities
  const intermediateOffices = Array.from(
    new Set(
      activities
        .map((a) => a.facility)
        .filter((f) => f && f !== originCity && f !== destCity && f.toLowerCase() !== "null" && f !== "Transit Hub")
    )
  ).slice(0, 2);

  intermediateOffices.forEach((office, i) => {
    routeMilestones.push({
      id: `m-transit-${i}`,
      name: office.split(" ")[0] || "Transit Hub",
      city: office,
      role: "transit",
      status: "completed",
    });
  });

  if (destCity) {
    routeMilestones.push({
      id: "m-dest",
      name: destCity,
      city: destStr,
      role: "destination",
      status: overallStage === "delivered" ? "completed" : overallStage === "out_for_delivery" ? "active" : "upcoming",
      timestamp: booking.delivery_confirmed_on
        ? formatDate(booking.delivery_confirmed_on)
        : booking.expected_delivery_date || "Expected Soon",
    });
  }

  // Weight and Tariff
  const weightStr = booking.weight_value
    ? `${booking.weight_value} ${parseInt(booking.weight_value) > 10 ? "grams" : "kg"}`
    : "";

  const tariffStr = booking.tariff ? `₹ ${booking.tariff}` : "";

  const lastUpdated = activities[0]?.date ? `${activities[0].date} · ${activities[0].time}` : "Updated Live";

  // Estimated Delivery
  const isDelivered = overallStage === "delivered";
  let etaDate = isDelivered ? "Delivered" : "In Transit";
  if (!isDelivered && booking.expected_delivery_date) {
    try {
      const ed = new Date(booking.expected_delivery_date);
      if (!isNaN(ed.getTime())) {
        etaDate = `Expected by ${ed.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}`;
      } else {
        etaDate = `Expected by ${booking.expected_delivery_date}`;
      }
    } catch {
      etaDate = `Expected by ${booking.expected_delivery_date}`;
    }
  }

  return {
    trackingNumber,
    courier: {
      id: courier.id,
      name: courier.name,
      shortName: courier.shortName,
      label: courier.label,
      badgeColor: courier.badgeColor,
      supportPhone: courier.supportPhone,
      supportEmail: courier.supportEmail,
      avgTransitDays: courier.avgTransitDays,
    },
    overallStatus: {
      stage: overallStage,
      label: overallStage.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      phrase,
      variant,
      timestamp: lastUpdated,
    },
    estimatedDelivery: {
      date: etaDate,
      confidence: isDelivered ? "100%" : "95%",
      rangeDays: courier.avgTransitDays,
      message: isDelivered
        ? `Delivered to recipient${destStr ? ` at ${destStr}` : ""}${booking.delivery_confirmed_on ? ` on ${formatDate(booking.delivery_confirmed_on)}` : ""}.`
        : activities[0]?.statusText
        ? `${activities[0].statusText}${activities[0].facility ? ` — ${activities[0].facility}` : ""}`
        : `Consignment is in transit with ${courier.name}.`,
    },
    bookingDetails: {
      trackingNumber,
      courierId: courier.id,
      courierName: courier.name,
      bookedAt: formatDate(booking.booked_on || booking.booking_date),
      origin: originStr,
      destination: destStr,
      articleType: formatArticleType(booking.article_type || booking.service_type),
      weight: weightStr,
      tariff: tariffStr,
      currentLocation: activities[0]?.facility || destStr,
    },
    activities,
    routeMilestones,
  };
}

const UPSTREAM_COURIER_MAP: Record<string, string> = {
  indiapost: "speedpost",
  "india-post": "speedpost",
  bluedart: "bluedart",
  "blue-dart": "bluedart",
  shreemaruti: "shreemaruti",
  "shree-maruti": "shreemaruti",
  shreeanjani: "shreeanjani",
  "shree-anjani": "shreeanjani",
  akashganga: "akashganga",
  "akash-ganga": "akashganga",
  emiratespost: "emiratespost",
  saudipost: "saudipost",
  omanpost: "omanpost",
  phlpost: "phlpost",
  posindonesia: "posindonesia",
};

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
];

function computeFreshEnvDigest(): string {
  // Fresh 16-hex-char session digest per lookup avoids per-fingerprint challenge throttling
  return randomBytes(8).toString("hex");
}

function mergeSetCookies(existingCookieStr: string, headers: Headers): string {
  const jar = new Map<string, string>();
  if (existingCookieStr) {
    for (const part of existingCookieStr.split(";")) {
      const idx = part.indexOf("=");
      if (idx > 0) {
        jar.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
      }
    }
  }
  const rawCookies: string[] =
    typeof (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === "function"
      ? (headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
      : headers.get("set-cookie")
      ? [headers.get("set-cookie") as string]
      : [];

  for (const c of rawCookies) {
    const kv = c.split(";")[0]?.trim();
    if (!kv) continue;
    const eq = kv.indexOf("=");
    if (eq > 0) {
      jar.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim());
    }
  }
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

async function queryViaNativeEngineIOPolling(
  trackingNumber: string,
  courierId: string,
  token: string,
  cookieStr: string,
  refererUrl: string,
  userAgent: string
): Promise<any> {
  const baseHeaders: Record<string, string> = {
    Cookie: cookieStr,
    Origin: "https://speedposttrack.io",
    Referer: refererUrl,
    "User-Agent": userAgent,
  };

  // Step 1: Engine.IO v4 handshake
  const openRes = await fetch(
    `https://speedposttrack.io/socket.io/?EIO=4&transport=polling&t=${Date.now()}`,
    { headers: baseHeaders, signal: AbortSignal.timeout(7000) }
  );
  if (!openRes.ok) {
    throw new Error(`Socket handshake failed: ${openRes.status}`);
  }
  cookieStr = mergeSetCookies(cookieStr, openRes.headers);
  baseHeaders.Cookie = cookieStr;

  const openPayload = await openRes.text();
  const openJsonMatch = openPayload.match(/0(\{.*\})/);
  if (!openJsonMatch) {
    throw new Error("Invalid Engine.IO handshake payload");
  }
  const { sid } = JSON.parse(openJsonMatch[1]);
  if (!sid) throw new Error("Missing Engine.IO session id");

  // Step 2: Connect Socket.IO default namespace ("40")
  const connRes = await fetch(
    `https://speedposttrack.io/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(sid)}`,
    {
      method: "POST",
      headers: { ...baseHeaders, "Content-Type": "text/plain;charset=UTF-8" },
      body: "40",
      signal: AbortSignal.timeout(7000),
    }
  );
  if (!connRes.ok) throw new Error(`Socket connect packet failed: ${connRes.status}`);

  // Step 3: Drain namespace connect confirmation ("40{...}")
  await fetch(
    `https://speedposttrack.io/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(sid)}&t=${Date.now()}`,
    { headers: baseHeaders, signal: AbortSignal.timeout(7000) }
  );

  // Step 4: Emit ["track", { trackingNumber, courierId, token }]
  const eventPacket = `42${JSON.stringify([
    "track",
    { trackingNumber, courierId, token },
  ])}`;
  const emitRes = await fetch(
    `https://speedposttrack.io/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(sid)}`,
    {
      method: "POST",
      headers: { ...baseHeaders, "Content-Type": "text/plain;charset=UTF-8" },
      body: eventPacket,
      signal: AbortSignal.timeout(7000),
    }
  );
  if (!emitRes.ok) throw new Error(`Socket track emit failed: ${emitRes.status}`);

  // Step 5: Poll until trackResult or trackError arrives
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const pollRes = await fetch(
      `https://speedposttrack.io/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(sid)}&t=${Date.now()}`,
      { headers: baseHeaders, signal: AbortSignal.timeout(10000) }
    );
    if (!pollRes.ok) throw new Error(`Socket poll failed: ${pollRes.status}`);
    const body = await pollRes.text();
    const packets = body.split("\x1e");
    let sawPing = false;

    for (const pkt of packets) {
      if (pkt === "2") {
        sawPing = true;
      } else if (pkt.startsWith("42")) {
        try {
          const [eventName, payload] = JSON.parse(pkt.slice(2));
          if (eventName === "trackResult") {
            return payload;
          }
          if (eventName === "trackError") {
            const errorObj = new Error(payload?.message || "Upstream query error") as Error & {
              code?: string;
              provider?: string;
            };
            if (payload?.code) errorObj.code = payload.code;
            if (payload?.provider) errorObj.provider = payload.provider;
            throw errorObj;
          }
        } catch (parseErr) {
          if (parseErr instanceof Error && "code" in parseErr) throw parseErr;
          if (parseErr instanceof Error && parseErr.message !== "Unexpected end of JSON input") {
            // Re-throw genuine trackError messages
            if (!parseErr.message.includes("JSON")) throw parseErr;
          }
        }
      }
    }

    if (sawPing) {
      await fetch(
        `https://speedposttrack.io/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(sid)}`,
        {
          method: "POST",
          headers: { ...baseHeaders, "Content-Type": "text/plain;charset=UTF-8" },
          body: "3",
          signal: AbortSignal.timeout(5000),
        }
      ).catch(() => {});
    }
  }

  throw new Error("Upstream tracking socket timed out");
}

function queryViaSocketIoClient(
  trackingNumber: string,
  courierId: string,
  token: string,
  cookieStr: string,
  refererUrl: string,
  userAgent: string
): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = io("https://speedposttrack.io", {
      transports: ["polling"],
      timeout: 12000,
      extraHeaders: {
        Cookie: cookieStr,
        Origin: "https://speedposttrack.io",
        Referer: refererUrl,
        "User-Agent": userAgent,
      },
    });

    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error("Upstream tracking socket timed out"));
    }, 12000);

    socket.on("connect", () => {
      socket.emit("track", { trackingNumber, courierId, token });
    });

    socket.on("connect_error", (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(new Error(err?.message || "Upstream socket connection failed"));
    });

    socket.on("trackResult", (data) => {
      clearTimeout(timer);
      socket.disconnect();
      resolve(data);
    });

    socket.on("trackError", (err) => {
      clearTimeout(timer);
      socket.disconnect();
      const errorObj = new Error(err?.message || "Upstream query error") as Error & {
        code?: string;
        provider?: string;
      };
      if (err?.code) errorObj.code = err.code;
      if (err?.provider) errorObj.provider = err.provider;
      reject(errorObj);
    });
  });
}

async function attemptLiveLookup(cleanNum: string, cleanCourier: string, attempt: number): Promise<any> {
  const userAgent = USER_AGENTS[attempt % USER_AGENTS.length];

  const url = `https://speedposttrack.io/tracking-result?d=${Buffer.from(
    JSON.stringify({ t: cleanNum, c: cleanCourier })
  ).toString("base64")}`;

  const getRes = await fetch(url, {
    headers: {
      "User-Agent": userAgent,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    signal: AbortSignal.timeout(7000),
  });

  let cookieStr = mergeSetCookies("", getRes.headers);
  const html = await getRes.text();

  // Extract inline socketAuth if pre-seeded in HTML, otherwise request /api/token with fresh env digest
  let token: string | null = null;
  const inlineMatch = html.match(/data-socket-auth='([^']+)'/);
  if (inlineMatch && inlineMatch[1] && inlineMatch[1] !== "null") {
    try {
      const parsedAuth = JSON.parse(inlineMatch[1]);
      if (parsedAuth?.token) token = parsedAuth.token;
    } catch {
      // Fall back to /api/token
    }
  }

  if (!token) {
    const postRes = await fetch("https://speedposttrack.io/api/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Referer: url,
        Origin: "https://speedposttrack.io",
        Cookie: cookieStr,
        "User-Agent": userAgent,
      },
      body: JSON.stringify({
        turnstileToken: null,
        env: computeFreshEnvDigest(),
      }),
      signal: AbortSignal.timeout(7000),
    });

    cookieStr = mergeSetCookies(cookieStr, postRes.headers);

    if (!postRes.ok) {
      throw new Error(`Session challenge response: ${postRes.status}`);
    }

    const tokenData = await postRes.json();
    token = tokenData?.socketAuth?.token || null;
  }

  if (!token) {
    throw new Error("No upstream token");
  }

  // Prefer native fetch() Engine.IO polling (respects NODE_USE_ENV_PROXY & standalone builds),
  // with socket.io-client as transport backup if handshake shape changes.
  try {
    return await queryViaNativeEngineIOPolling(
      cleanNum,
      cleanCourier,
      token,
      cookieStr,
      url,
      userAgent
    );
  } catch (nativeErr: any) {
    if (nativeErr?.code === "NOT_FOUND" || nativeErr?.code === "SERVICE_UNAVAILABLE") {
      throw nativeErr;
    }
    return await queryViaSocketIoClient(
      cleanNum,
      cleanCourier,
      token,
      cookieStr,
      url,
      userAgent
    );
  }
}

export async function fetchLiveTracking(trackingNumber: string, courierId: string): Promise<any> {
  const cleanNum = trackingNumber.trim().toUpperCase();
  const rawCourier = courierId.trim().toLowerCase();
  const cleanCourier = UPSTREAM_COURIER_MAP[rawCourier] || rawCourier;

  try {
    return await attemptLiveLookup(cleanNum, cleanCourier, 0);
  } catch (firstErr: any) {
    // Retry once with fresh cookies/fingerprint on transient challenge or transport failures
    const msg = String(firstErr?.message || "");
    const isBusinessMiss =
      firstErr?.code === "NOT_FOUND" || firstErr?.code === "SERVICE_UNAVAILABLE";
    if (!isBusinessMiss && (msg.includes("403") || msg.includes("timed out") || msg.includes("connection"))) {
      return await attemptLiveLookup(cleanNum, cleanCourier, 1);
    }
    throw firstErr;
  }
}
