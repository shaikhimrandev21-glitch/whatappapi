import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { canAccessSession } from "@/lib/api-auth";
import { enforceCapability } from "@/lib/rate-limit";
import { csvCell } from "@/lib/broadcast";

export async function GET(request: NextRequest, { params }: { params: Promise<{ sessionId: string }> }) {
    try {
        const gate = await enforceCapability(request, "broadcast");
        if (gate.error) return gate.error;
        const { sessionId } = await params;
        if (!(await canAccessSession(gate.user.id, gate.user.role, sessionId))) {
            return NextResponse.json({ status: false, message: "Forbidden" }, { status: 403 });
        }
        const dbSession = await prisma.session.findUnique({ where: { sessionId }, select: { id: true } });
        const campaignId = new URL(request.url).searchParams.get("campaignId");
        if (!dbSession || !campaignId) return NextResponse.json({ status: false, message: "Broadcast not found" }, { status: 404 });

        const campaign = await prisma.broadcastCampaign.findFirst({
            where: { id: campaignId, sessionId: dbSession.id },
            include: { recipients: { orderBy: { createdAt: "asc" } } },
        });
        if (!campaign) return NextResponse.json({ status: false, message: "Broadcast not found" }, { status: 404 });

        const lines = ["number,name,status,sent_at,attempts,error"];
        for (const recipient of campaign.recipients) {
            lines.push([
                recipient.phone,
                recipient.name,
                recipient.status,
                recipient.sentAt?.toISOString() || "",
                recipient.attempts,
                recipient.error || "",
            ].map(csvCell).join(","));
        }
        const csv = `\uFEFF${lines.join("\r\n")}`;
        return new NextResponse(csv, {
            headers: {
                "Content-Type": "text/csv; charset=utf-8",
                "Content-Disposition": `attachment; filename="broadcast-${campaign.id}.csv"`,
                "Cache-Control": "no-store",
            },
        });
    } catch (error) {
        console.error("Broadcast report error", error);
        return NextResponse.json({ status: false, message: "Could not create the CSV report" }, { status: 500 });
    }
}
