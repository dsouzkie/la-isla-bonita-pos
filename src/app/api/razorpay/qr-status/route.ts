import { NextRequest, NextResponse } from "next/server";

export async function GET(req: NextRequest) {
  const keyId = (process.env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
  const qrId = req.nextUrl.searchParams.get("qr_id")?.trim() || "";

  if (!keyId || !keySecret || !qrId) {
    return NextResponse.json({ paid: false }, { status: 200 });
  }

  try {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const rzpRes = await fetch(
      `https://api.razorpay.com/v1/payments/qr_codes/${encodeURIComponent(qrId)}`,
      {
        method: "GET",
        headers: { Authorization: `Basic ${auth}` },
        cache: "no-store",
      }
    );

    if (!rzpRes.ok) {
      return NextResponse.json({ paid: false }, { status: 200 });
    }

    const data = (await rzpRes.json()) as {
      status?: string;
      payments_count_received?: number;
      payments_amount_received?: number;
      payment_amount?: number;
    };

    const paid =
      (data.payments_count_received ?? 0) >= 1 ||
      (data.status === "closed" &&
        (data.payments_amount_received ?? 0) >= (data.payment_amount ?? 1));

    return NextResponse.json({
      paid,
      status: data.status || "active",
      amount_received: (data.payments_amount_received ?? 0) / 100,
    });
  } catch {
    return NextResponse.json({ paid: false }, { status: 200 });
  }
}
