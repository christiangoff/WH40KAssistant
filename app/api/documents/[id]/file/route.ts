import { NextRequest, NextResponse } from "next/server";
import getDb from "@/lib/db";
import { getUserFromRequest } from "@/lib/auth";
import { createReadStream, existsSync } from "fs";
import { stat } from "fs/promises";
import path from "path";
import { Readable } from "stream";

const UPLOADS_DIR = path.join(process.cwd(), "data", "uploads");

const SAFE_INLINE_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "text/plain",
]);

interface DocRow {
  id: number;
  name: string;
  original_filename: string;
  stored_filename: string;
  mimetype: string;
  size: number;
  uploaded_by: number;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = getUserFromRequest(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const db = getDb();
  const doc = db.prepare("SELECT * FROM documents WHERE id = ?").get(id) as DocRow | undefined;
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const canAccess =
    doc.uploaded_by === user.id ||
    user.role === "admin" ||
    !!db.prepare(
      "SELECT 1 FROM document_shares WHERE document_id = ? AND (shared_with = ? OR shared_with IS NULL)"
    ).get(id, user.id);

  if (!canAccess) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const filePath = path.join(UPLOADS_DIR, doc.stored_filename);
  if (!existsSync(filePath)) return NextResponse.json({ error: "File missing" }, { status: 404 });

  const fileStat = await stat(filePath);
  const stream = createReadStream(filePath);
  const webStream = Readable.toWeb(stream) as ReadableStream;

  // The stored mimetype is whatever the uploader's browser claimed, so only types that can't
  // run script are rendered inline. Any other text/* (HTML, SVG-as-text, ...) is shown as plain
  // text, and everything else (incl. image/svg+xml) is forced to download — otherwise an uploaded
  // HTML file would execute on this origin with the viewer's session.
  const safeInline = SAFE_INLINE_TYPES.has(doc.mimetype);
  const contentType = safeInline
    ? doc.mimetype
    : doc.mimetype.startsWith("text/")
      ? "text/plain; charset=utf-8"
      : "application/octet-stream";
  const disposition = safeInline || doc.mimetype.startsWith("text/") ? "inline" : "attachment";

  return new Response(webStream, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(doc.original_filename)}`,
      "Content-Length": fileStat.size.toString(),
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
