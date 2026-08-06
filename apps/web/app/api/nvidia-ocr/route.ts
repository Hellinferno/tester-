import { NextRequest, NextResponse } from 'next/server';

// NVIDIA's hosted OCR API (ai.api.nvidia.com) sends no CORS headers, so the
// browser can't call it directly. This route forwards the request server-side.
// The user's key arrives per request from their browser and is never stored.

const MODEL_RE = /^[\w.-]+\/[\w.-]+$/;

export async function POST(req: NextRequest) {
  let body: { apiKey?: string; model?: string; imageDataUrl?: string; mergeLevel?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const { apiKey, model, imageDataUrl, mergeLevel } = body;
  if (!apiKey || !model || !imageDataUrl) {
    return NextResponse.json({ error: 'apiKey, model and imageDataUrl are required' }, { status: 400 });
  }
  if (!MODEL_RE.test(model)) return NextResponse.json({ error: 'Invalid model id' }, { status: 400 });
  try {
    const res = await fetch(`https://ai.api.nvidia.com/v1/cv/${model}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        input: [{ type: 'image_url', url: imageDataUrl }],
        merge_levels: [mergeLevel || 'paragraph'],
      }),
    });
    const text = await res.text();
    return new NextResponse(text, {
      status: res.status,
      headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/json' },
    });
  } catch (e) {
    return NextResponse.json({ error: `Upstream request failed: ${String(e)}` }, { status: 502 });
  }
}
