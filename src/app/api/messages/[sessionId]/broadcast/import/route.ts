import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { canAccessSession } from "@/lib/api-auth";
import { enforceCapability } from "@/lib/rate-limit";
import { cleanBroadcastRecipients, BROADCAST_MAX_RECIPIENTS } from "@/lib/broadcast";
import { readBroadcastRows } from "@/lib/broadcast-xlsx";

export async function POST(request: NextRequest, { params }: { params: Promise<{ sessionId: string }> }) {
    try {
        const gate = await enforceCapability(request, "broadcast");
        if (gate.error) return gate.error;
        const { sessionId } = await params;
        if (!(await canAccessSession(gate.user.id, gate.user.role, sessionId))) {
            return NextResponse.json({ status: false, message: "Forbidden" }, { status: 403 });
        }
        const session = await prisma.session.findUnique({ where: { sessionId }, select: { id: true } });
        if (!session) return NextResponse.json({ status: false, message: "Session not found" }, { status: 404 });

        const form = await request.formData();
        const fileValue = form.get("file");
        if (!fileValue || typeof fileValue === "string") return NextResponse.json({ status: false, message: "Choose an .xlsx file." }, { status: 400 });
        const file = fileValue;
        if (!file.name.toLowerCase().endsWith(".xlsx")) {
            return NextResponse.json({ status: false, message: "Only .xlsx files are supported." }, { status: 400 });
        }
        if (file.size <= 0 || file.size > 8 * 1024 * 1024) {
            return NextResponse.json({ status: false, message: "Excel file must be between 1 byte and 8 MB." }, { status: 400 });
        }

        const rows = readBroadcastRows(Buffer.from(await file.arrayBuffer()));
        if (rows.length > BROADCAST_MAX_RECIPIENTS) {
            return NextResponse.json({ status: false, message: `The worksheet can contain at most ${BROADCAST_MAX_RECIPIENTS} data rows.` }, { status: 400 });
        }
        const cleaned = cleanBroadcastRecipients(rows);
        const blockedRows = cleaned.recipients.length
            ? await prisma.broadcastBlock.findMany({
                where: { sessionId: session.id, phone: { in: cleaned.recipients.map((recipient) => recipient.number) } },
                select: { phone: true },
            })
            : [];
        const blockedNumbers = new Set(blockedRows.map((row) => row.phone));
        const recipients = cleaned.recipients.filter((recipient) => !blockedNumbers.has(recipient.number));

        return NextResponse.json({
            status: true,
            data: {
                recipients,
                summary: {
                    valid: recipients.length,
                    duplicate: cleaned.duplicateCount,
                    invalid: cleaned.invalidCount,
                    blocked: blockedRows.length,
                },
            },
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : "Could not read the Excel file.";
        return NextResponse.json({ status: false, message }, { status: 400 });
    }
}
