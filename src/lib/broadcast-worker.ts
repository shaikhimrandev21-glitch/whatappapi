import { prisma } from "@/lib/prisma";
import { ChatService } from "@/modules/whatsapp/chat.service";
import { BROADCAST_DAILY_LIMIT, getDailyBroadcastUsage, renderBroadcastMessage } from "@/lib/broadcast";

interface BroadcastControl {
    campaignId: string;
    sessionId: string;
    stopRequested: boolean;
}

type BroadcastGlobal = typeof globalThis & {
    __webotBroadcastWorkers?: Map<string, BroadcastControl>;
};

const globalForBroadcast = globalThis as BroadcastGlobal;
const workers = globalForBroadcast.__webotBroadcastWorkers ??= new Map<string, BroadcastControl>();

const shortWait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForDelay(control: BroadcastControl, durationMs: number) {
    const finishAt = Date.now() + durationMs;
    while (!control.stopRequested && Date.now() < finishAt) {
        await shortWait(Math.min(300, finishAt - Date.now()));
    }
}

async function runCampaign(control: BroadcastControl, whatsappSessionId: string) {
    const campaign = await prisma.broadcastCampaign.findUnique({
        where: { id: control.campaignId },
        include: { recipients: { orderBy: { createdAt: "asc" } } },
    });
    if (!campaign) return;

    await prisma.broadcastCampaign.update({ where: { id: campaign.id }, data: { status: "running", completedAt: null } });
    let limitReached = false;
    const pending = campaign.recipients.filter((recipient) => recipient.status !== "sent" && recipient.status !== "blocked");

    for (let index = 0; index < pending.length; index++) {
        if (control.stopRequested) break;

        const usedToday = await getDailyBroadcastUsage(campaign.sessionId);
        if (usedToday >= BROADCAST_DAILY_LIMIT) {
            limitReached = true;
            break;
        }

        const recipient = pending[index];
        const blocked = await prisma.broadcastBlock.findUnique({
            where: { sessionId_phone: { sessionId: campaign.sessionId, phone: recipient.phone } },
            select: { id: true },
        });
        if (blocked) {
            await prisma.broadcastRecipient.update({
                where: { id: recipient.id },
                data: { status: "blocked", error: "Recipient replied STOP." },
            });
            continue;
        }

        await prisma.broadcastRecipient.update({
            where: { id: recipient.id },
            data: { status: "sending", attempts: { increment: 1 }, error: null },
        });

        try {
            const text = renderBroadcastMessage(campaign.messageTemplate, recipient.name);
            await ChatService.sendTextMessage(whatsappSessionId, `${recipient.phone}@s.whatsapp.net`, { text });
            await prisma.broadcastRecipient.update({
                where: { id: recipient.id },
                data: { status: "sent", sentAt: new Date(), error: null },
            });
        } catch (error) {
            const reason = error instanceof Error ? error.message : "Failed to send message";
            await prisma.broadcastRecipient.update({
                where: { id: recipient.id },
                data: { status: "failed", error: reason.slice(0, 2000) },
            });
        }

        if (index < pending.length - 1 && !control.stopRequested) {
            await waitForDelay(control, 20_000 + Math.floor(Math.random() * 20_001));
        }
    }

    const status = control.stopRequested ? "stopped" : limitReached ? "paused_limit" : "completed";
    await prisma.broadcastCampaign.update({
        where: { id: campaign.id },
        data: { status, completedAt: status === "completed" ? new Date() : null },
    });
}

export function isBroadcastActive(campaignId: string) {
    return workers.has(campaignId);
}

export function isSessionBroadcastActive(sessionId: string) {
    return [...workers.values()].some((worker) => worker.sessionId === sessionId);
}

export function requestBroadcastStop(campaignId: string) {
    const worker = workers.get(campaignId);
    if (!worker) return false;
    worker.stopRequested = true;
    return true;
}

export function startBroadcastWorker(campaignId: string, whatsappSessionId: string) {
    if (workers.has(campaignId)) return false;
    if (isSessionBroadcastActive(whatsappSessionId)) return false;

    const control: BroadcastControl = { campaignId, sessionId: whatsappSessionId, stopRequested: false };
    workers.set(campaignId, control);
    void runCampaign(control, whatsappSessionId)
        .catch(async (error) => {
            console.error("Broadcast worker failed", error);
            try {
                await prisma.broadcastCampaign.update({
                    where: { id: campaignId },
                    data: { status: "stopped", completedAt: null },
                });
                await prisma.broadcastRecipient.updateMany({
                    where: { campaignId, status: "sending" },
                    data: { status: "pending", error: "The broadcast stopped unexpectedly. Resume to retry." },
                });
            } catch (updateError) {
                console.error("Could not update failed broadcast state", updateError);
            }
        })
        .finally(() => workers.delete(campaignId));
    return true;
}
