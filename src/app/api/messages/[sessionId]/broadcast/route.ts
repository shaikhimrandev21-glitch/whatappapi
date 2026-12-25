import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { canAccessSession } from "@/lib/api-auth";
import { enforceApiQuota, enforceCapability } from "@/lib/rate-limit";
import {
    BROADCAST_DAILY_LIMIT,
    BROADCAST_MAX_RECIPIENTS,
    cleanBroadcastRecipients,
    getDailyBroadcastUsage,
} from "@/lib/broadcast";
import {
    isBroadcastActive,
    isSessionBroadcastActive,
    requestBroadcastStop,
    startBroadcastWorker,
} from "@/lib/broadcast-worker";

type RouteContext = { params: Promise<{ sessionId: string }> };

async function accessibleSession(request: NextRequest, sessionId: string) {
    const gate = await enforceCapability(request, "broadcast");
    if (gate.error) return { error: gate.error } as const;
    const allowed = await canAccessSession(gate.user.id, gate.user.role, sessionId);
    if (!allowed) {
        return { error: NextResponse.json({ status: false, message: "Forbidden" }, { status: 403 }) } as const;
    }
    const session = await prisma.session.findUnique({ where: { sessionId }, select: { id: true } });
    if (!session) return { error: NextResponse.json({ status: false, message: "Session not found" }, { status: 404 }) } as const;
    return { user: gate.user, session } as const;
}

export async function GET(request: NextRequest, { params }: RouteContext) {
    try {
        const { sessionId } = await params;
        const access = await accessibleSession(request, sessionId);
        if ("error" in access) return access.error;
        const dailySent = await getDailyBroadcastUsage(access.session.id);
        const campaignId = new URL(request.url).searchParams.get("campaignId");

        if (campaignId) {
            const campaign = await prisma.broadcastCampaign.findFirst({
                where: { id: campaignId, sessionId: access.session.id },
                include: { recipients: { orderBy: { createdAt: "asc" } } },
            });
            if (!campaign) return NextResponse.json({ status: false, message: "Broadcast not found" }, { status: 404 });

            if (campaign.status === "running" && !isBroadcastActive(campaign.id)) {
                await prisma.broadcastRecipient.updateMany({
                    where: { campaignId: campaign.id, status: "sending" },
                    data: { status: "pending", error: "The server restarted before this recipient finished." },
                });
                await prisma.broadcastCampaign.update({ where: { id: campaign.id }, data: { status: "stopped" } });
                campaign.status = "stopped";
                campaign.recipients = await prisma.broadcastRecipient.findMany({
                    where: { campaignId: campaign.id },
                    orderBy: { createdAt: "asc" },
                });
            }

            return NextResponse.json({ status: true, data: { campaign, dailySent, dailyLimit: BROADCAST_DAILY_LIMIT } });
        }

        const campaigns = await prisma.broadcastCampaign.findMany({
            where: { sessionId: access.session.id },
            orderBy: { createdAt: "desc" },
            take: 20,
            include: { _count: { select: { recipients: true } } },
        });
        return NextResponse.json({ status: true, data: { campaigns, dailySent, dailyLimit: BROADCAST_DAILY_LIMIT } });
    } catch (error) {
        console.error("Broadcast fetch error", error);
        return NextResponse.json({ status: false, message: "Could not load broadcast data" }, { status: 500 });
    }
}

export async function POST(request: NextRequest, { params }: RouteContext) {
    try {
        const { sessionId } = await params;
        const access = await accessibleSession(request, sessionId);
        if ("error" in access) return access.error;

        const body = await request.json();
        const action = String(body?.action || "start");
        if (action === "stop") {
            const campaign = await prisma.broadcastCampaign.findFirst({
                where: { id: String(body.campaignId || ""), sessionId: access.session.id },
                select: { id: true },
            });
            if (!campaign) return NextResponse.json({ status: false, message: "Broadcast not found" }, { status: 404 });
            if (!requestBroadcastStop(campaign.id)) {
                await prisma.broadcastCampaign.update({ where: { id: campaign.id }, data: { status: "stopped", completedAt: null } });
            }
            return NextResponse.json({ status: true, message: "Broadcast stopped" });
        }

        const quota = await enforceApiQuota(request, "broadcast");
        if (quota.error) return quota.error;

        if (action === "test") {
            if (isSessionBroadcastActive(sessionId)) {
                return NextResponse.json({ status: false, message: "Stop the active broadcast before sending a test message." }, { status: 409 });
            }
            const cleaned = cleanBroadcastRecipients([{ number: body.number, name: body.name }]);
            const recipient = cleaned.recipients[0];
            const messageTemplate = String(body.messageTemplate || "").trim();
            if (!recipient || !messageTemplate) {
                return NextResponse.json({ status: false, message: "Enter a valid Indian mobile number and message." }, { status: 400 });
            }
            const blocked = await prisma.broadcastBlock.findUnique({
                where: { sessionId_phone: { sessionId: access.session.id, phone: recipient.number } },
            });
            if (blocked) return NextResponse.json({ status: false, message: "This number is on the STOP block list." }, { status: 400 });
            const dailySent = await getDailyBroadcastUsage(access.session.id);
            if (dailySent >= BROADCAST_DAILY_LIMIT) {
                return NextResponse.json({ status: false, message: "India-time daily limit of 50 messages has been reached." }, { status: 429 });
            }
            const { ChatService } = await import("@/modules/whatsapp/chat.service");
            await ChatService.sendTextMessage(sessionId, `${recipient.number}@s.whatsapp.net`, {
                text: messageTemplate.replace(/\{name\}/gi, recipient.name || "there"),
            });
            await prisma.broadcastTestSend.create({ data: { sessionId: access.session.id, phone: recipient.number } });
            return NextResponse.json({ status: true, message: "Test message sent", data: { dailySent: dailySent + 1 } });
        }

        if (action !== "start") return NextResponse.json({ status: false, message: "Unknown broadcast action" }, { status: 400 });

        let campaignId = typeof body.campaignId === "string" ? body.campaignId : "";
        let campaign = campaignId
            ? await prisma.broadcastCampaign.findFirst({ where: { id: campaignId, sessionId: access.session.id } })
            : null;

        if (campaignId && !campaign) {
            return NextResponse.json({ status: false, message: "Broadcast not found" }, { status: 404 });
        }

        if (!campaign) {
            const messageTemplate = String(body.messageTemplate || "").trim();
            const cleaned = cleanBroadcastRecipients(Array.isArray(body.recipients) ? body.recipients : []);
            if (!messageTemplate) return NextResponse.json({ status: false, message: "Message template is required." }, { status: 400 });
            if (cleaned.recipients.length === 0) return NextResponse.json({ status: false, message: "No valid recipients were supplied." }, { status: 400 });
            if (cleaned.recipients.length > BROADCAST_MAX_RECIPIENTS) {
                return NextResponse.json({ status: false, message: `A broadcast can contain at most ${BROADCAST_MAX_RECIPIENTS} recipients.` }, { status: 400 });
            }

            const numbers = cleaned.recipients.map((recipient) => recipient.number);
            const blocked = await prisma.broadcastBlock.findMany({
                where: { sessionId: access.session.id, phone: { in: numbers } },
                select: { phone: true },
            });
            const blockedNumbers = new Set(blocked.map((item) => item.phone));
            const eligible = cleaned.recipients.filter((recipient) => !blockedNumbers.has(recipient.number));
            if (eligible.length === 0) return NextResponse.json({ status: false, message: "Every valid number is on the STOP block list." }, { status: 400 });

            const dailySent = await getDailyBroadcastUsage(access.session.id);
            if (dailySent >= BROADCAST_DAILY_LIMIT) {
                return NextResponse.json({ status: false, message: "India-time daily limit of 50 messages has been reached." }, { status: 429 });
            }

            campaign = await prisma.broadcastCampaign.create({
                data: {
                    sessionId: access.session.id,
                    messageTemplate,
                    recipients: {
                        create: eligible.map((recipient) => ({ phone: recipient.number, name: recipient.name })),
                    },
                },
            });
            campaignId = campaign.id;
        }

        if (isSessionBroadcastActive(sessionId)) {
            return NextResponse.json({ status: false, message: "A broadcast is already running for this WhatsApp session." }, { status: 409 });
        }
        await prisma.broadcastCampaign.update({ where: { id: campaign.id }, data: { status: "running", completedAt: null } });
        const started = startBroadcastWorker(campaign.id, sessionId);
        if (!started) {
            await prisma.broadcastCampaign.update({ where: { id: campaign.id }, data: { status: "stopped" } });
            return NextResponse.json({ status: false, message: "A broadcast is already running for this WhatsApp session." }, { status: 409 });
        }

        return NextResponse.json({
            status: true,
            message: "Broadcast started. Messages are sent with a random 20–40 second delay.",
            data: { campaignId, total: await prisma.broadcastRecipient.count({ where: { campaignId } }) },
        });
    } catch (error) {
        console.error("Broadcast start error", error);
        return NextResponse.json({ status: false, message: "Failed to start broadcast" }, { status: 500 });
    }
}
