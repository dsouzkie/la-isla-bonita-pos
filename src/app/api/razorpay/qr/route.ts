import { NextRequest, NextResponse } from "next/server";

export async function POST(req: NextRequest) {
  const keyId = (process.env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();

  if (!keyId || !keySecret) {
    return NextResponse.json(
      { enabled: false, error: "Razorpay keys not configured." },
      { status: 200 }
    );
  }

  try {
    const body = (await req.json()) as {
      amount?: number;
      reference?: string;
      customerName?: string;
    };
    const amountInr = Number(body.amount || 0);
    const amountPaise = Math.round(amountInr * 100);
    if (amountPaise < 100) {
      return NextResponse.json(
        { enabled: false, error: "Amount must be at least ₹1." },
        { status: 400 }
      );
    }

    const closeBy = Math.floor(Date.now() / 1000) + 15 * 60; // 15 minutes
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");

    const rzpRes = await fetch("https://api.razorpay.com/v1/payments/qr_codes", {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        type: "upi_qr",
        name: "La Isla Bonita",
        usage: "single_use",
        fixed_amount: true,
        payment_amount: amountPaise,
        description: (body.reference || "La Isla Bonita POS").slice(0, 60),
        close_by: closeBy,
        notes: {
          source: "la-isla-bonita-pos",
          reference: String(body.reference || "").slice(0, 60),
          customer: String(body.customerName || "").slice(0, 60),
        },
      }),
    });

    const data = (await rzpRes.json()) as {
      id?: string;
      image_url?: string;
      error?: { description?: string };
    };

    if (!rzpRes.ok || !data.id || !data.image_url) {
      return NextResponse.json(
        {
          enabled: false,
          error: data.error?.description || "Could not create Razorpay QR.",
        },
        { status: 200 }
      );
    }

    return NextResponse.json({
      enabled: true,
      qr_id: data.id,
      image_url: data.image_url,
    });
  } catch (err) {
    return NextResponse.json(
      {
        enabled: false,
        error: err instanceof Error ? err.message : "Razorpay QR failed.",
      },
      { status: 200 }
    );
  }
}
