"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2, Play, RefreshCw, Send, Square, Upload, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SessionGuard } from "@/components/dashboard/session-guard";
import { useSession } from "@/components/dashboard/session-provider";

interface Recipient {
    number: string;
    name: string;
    status?: string;
    attempts?: number;
    sentAt?: string | null;
    error?: string | null;
}

interface Campaign {
    id: string;
    messageTemplate: string;
    status: string;
    createdAt: string;
    completedAt?: string | null;
    recipients: Recipient[];
}

interface CampaignSummary {
    id: string;
    status: string;
    createdAt: string;
    _count: { recipients: number };
}

interface ImportSummary {
    valid: number;
    duplicate: number;
    invalid: number;
    blocked: number;
}

export default function BroadcastPage() {
    const { sessionId } = useSession();
    const [file, setFile] = useState<File | null>(null);
    const [recipients, setRecipients] = useState<Recipient[]>([]);
    const [summary, setSummary] = useState<ImportSummary | null>(null);
    const [template, setTemplate] = useState("");
    const [testNumber, setTestNumber] = useState("");
    const [testName, setTestName] = useState("Test");
    const [campaignId, setCampaignId] = useState<string | null>(null);
    const [campaign, setCampaign] = useState<Campaign | null>(null);
    const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
    const [dailySent, setDailySent] = useState(0);
    const [busy, setBusy] = useState(false);

    const baseUrl = sessionId ? `/api/messages/${encodeURIComponent(sessionId)}/broadcast` : "";
    const templatePreview = useMemo(() => {
        const first = recipients[0];
        return template.replace(/\{name\}/gi, first?.name?.trim() || "there");
    }, [recipients, template]);

    const refreshCampaigns = async () => {
        if (!baseUrl) return;
        const response = await fetch(baseUrl, { cache: "no-store" });
        const result = await response.json();
        if (!response.ok || !result.status) throw new Error(result.message || "Could not load broadcasts");
        setCampaigns(result.data.campaigns || []);
        setDailySent(result.data.dailySent || 0);
    };

    useEffect(() => {
        setCampaignId(null);
        setCampaign(null);
        setRecipients([]);
        setSummary(null);
        if (!baseUrl) return;
        refreshCampaigns().catch((error) => toast.error(error.message));
        // baseUrl changes only with the selected WhatsApp session.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessionId]);

    useEffect(() => {
        if (!campaignId || !baseUrl || campaign?.status !== "running") return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout>;
        const poll = async () => {
            try {
                const response = await fetch(`${baseUrl}?campaignId=${encodeURIComponent(campaignId)}`, { cache: "no-store" });
                const result = await response.json();
                if (!stopped && response.ok && result.status) {
                    setCampaign(result.data.campaign);
                    setDailySent(result.data.dailySent || 0);
                    if (result.data.campaign.status !== "running") refreshCampaigns().catch(() => undefined);
                }
            } catch {
                // Keep polling while the campaign is active.
            }
            if (!stopped) timer = setTimeout(poll, 2000);
        };
        timer = setTimeout(poll, 700);
        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, [campaignId, campaign?.status, baseUrl]);

    const importWorkbook = async () => {
        if (!file || !baseUrl) return;
        setBusy(true);
        try {
            const form = new FormData();
            form.append("file", file);
            const response = await fetch(`${baseUrl}/import`, { method: "POST", body: form });
            const result = await response.json();
            if (!response.ok || !result.status) throw new Error(result.message || "Excel upload failed");
            setRecipients(result.data.recipients || []);
            setSummary(result.data.summary);
            setCampaignId(null);
            setCampaign(null);
            toast.success(`${result.data.summary.valid} valid numbers ready for preview`);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Excel upload failed");
        } finally {
            setBusy(false);
        }
    };

    const loadCampaign = async (id: string) => {
        if (!baseUrl) return;
        try {
            const response = await fetch(`${baseUrl}?campaignId=${encodeURIComponent(id)}`, { cache: "no-store" });
            const result = await response.json();
            if (!response.ok || !result.status) throw new Error(result.message || "Could not load campaign");
            setCampaignId(id);
            setCampaign(result.data.campaign);
            setRecipients(result.data.campaign.recipients || []);
            setTemplate(result.data.campaign.messageTemplate);
            setDailySent(result.data.dailySent || 0);
            setSummary(null);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Could not load campaign");
        }
    };

    const sendTest = async () => {
        if (!baseUrl || !testNumber.trim() || !template.trim()) return;
        setBusy(true);
        try {
            const response = await fetch(baseUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "test", number: testNumber, name: testName, messageTemplate: template }),
            });
            const result = await response.json();
            if (!response.ok || !result.status) throw new Error(result.message || "Test message failed");
            setDailySent(result.data.dailySent || dailySent + 1);
            toast.success("Test message sent");
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Test message failed");
        } finally {
            setBusy(false);
        }
    };

    const startBroadcast = async () => {
        if (!baseUrl || !template.trim() || (!campaignId && recipients.length === 0)) return;
        setBusy(true);
        try {
            const response = await fetch(baseUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    action: "start",
                    campaignId: campaignId || undefined,
                    recipients: campaignId ? undefined : recipients,
                    messageTemplate: template,
                }),
            });
            const result = await response.json();
            if (!response.ok || !result.status) throw new Error(result.message || "Could not start broadcast");
            setCampaignId(result.data.campaignId);
            await loadCampaign(result.data.campaignId);
            toast.success("Broadcast started. A random 20–40 second delay is used between messages.");
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Could not start broadcast");
        } finally {
            setBusy(false);
            refreshCampaigns().catch(() => undefined);
        }
    };

    const stopBroadcast = async () => {
        if (!baseUrl || !campaignId) return;
        setBusy(true);
        try {
            const response = await fetch(baseUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "stop", campaignId }),
            });
            const result = await response.json();
            if (!response.ok || !result.status) throw new Error(result.message || "Could not stop broadcast");
            toast.info("Stop requested. The current message will finish first.");
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Could not stop broadcast");
        } finally {
            setBusy(false);
        }
    };

    const visibleRecipients = campaign?.recipients || recipients;
    const sentCount = campaign?.recipients.filter((recipient) => recipient.status === "sent").length || 0;
    const failedCount = campaign?.recipients.filter((recipient) => recipient.status === "failed").length || 0;
    const blockedCount = campaign?.recipients.filter((recipient) => recipient.status === "blocked").length || 0;
    const sendingRecipient = campaign?.recipients.find((recipient) => recipient.status === "sending");

    return (
        <SessionGuard>
            <div className="space-y-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                        <h1 className="text-2xl font-bold">Broadcast</h1>
                        <p className="mt-1 text-sm text-muted-foreground">Excel se contacts lo, preview check karo, phir message bhejo.</p>
                    </div>
                    <Badge variant={dailySent >= 50 ? "destructive" : "secondary"} className="w-fit px-3 py-1">
                        Aaj: {dailySent}/50 messages (India time)
                    </Badge>
                </div>

                <div className="grid gap-4 lg:grid-cols-2">
                    <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2"><FileSpreadsheet className="h-5 w-5" /> Excel contact list</CardTitle>
                            <CardDescription>First sheet mein `number` header zaroori hai; `name` optional hai. 10 digit Indian mobile par 91 add hoga.</CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="space-y-2">
                                <Label htmlFor="broadcast-file">.xlsx file</Label>
                                <Input id="broadcast-file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => setFile(event.target.files?.[0] || null)} disabled={busy} />
                            </div>
                            <Button onClick={importWorkbook} disabled={!file || busy}>
                                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
                                Upload and clean numbers
                            </Button>
                            {summary && (
                                <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                                    <CountBox label="Ready" value={summary.valid} />
                                    <CountBox label="Duplicate removed" value={summary.duplicate} />
                                    <CountBox label="Invalid removed" value={summary.invalid} />
                                    <CountBox label="STOP blocked" value={summary.blocked} />
                                </div>
                            )}
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle>Message template</CardTitle>
                            <CardDescription><code>{"{name}"}</code> ko Excel ke name column se replace kiya jayega.</CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="space-y-2">
                                <Label htmlFor="broadcast-template">Message</Label>
                                <Textarea id="broadcast-template" className="min-h-28" placeholder="Namaste {name}, aapke liye ek update hai..." value={template} onChange={(event) => setTemplate(event.target.value)} disabled={busy || !!campaignId} />
                            </div>
                            <div className="rounded-md border bg-muted/30 p-3">
                                <div className="mb-1 text-xs font-medium text-muted-foreground">Preview{recipients[0] ? ` · ${recipients[0].name || recipients[0].number}` : ""}</div>
                                <p className="whitespace-pre-wrap text-sm">{templatePreview || "Template yahan dikhega."}</p>
                            </div>
                            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                                <div className="space-y-2">
                                    <Label htmlFor="test-number">Test number</Label>
                                    <Input id="test-number" placeholder="9876543210" value={testNumber} onChange={(event) => setTestNumber(event.target.value)} disabled={busy} />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="test-name">Test name</Label>
                                    <Input id="test-name" value={testName} onChange={(event) => setTestName(event.target.value)} disabled={busy} />
                                </div>
                                <Button variant="outline" onClick={sendTest} disabled={busy || !template.trim() || !testNumber.trim()}>
                                    <Send className="mr-2 h-4 w-4" /> Test
                                </Button>
                            </div>
                        </CardContent>
                    </Card>
                </div>

                <Card>
                    <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
                        <div>
                            <CardTitle>Preview and send</CardTitle>
                            <CardDescription>{visibleRecipients.length} cleaned recipient(s). Delay 20–40 seconds; daily maximum 50 successful messages including tests.</CardDescription>
                        </div>
                        <div className="flex gap-2">
                            {campaignId && <Button asChild variant="outline"><a href={`${baseUrl}/report?campaignId=${encodeURIComponent(campaignId)}`}><Download className="mr-2 h-4 w-4" /> CSV report</a></Button>}
                            {campaign?.status === "running" ? (
                                <Button variant="destructive" onClick={stopBroadcast} disabled={busy}><Square className="mr-2 h-4 w-4" /> Stop</Button>
                            ) : (
                                <Button onClick={startBroadcast} disabled={busy || dailySent >= 50 || !template.trim() || (visibleRecipients.length === 0)}>
                                    {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : campaignId ? <RefreshCw className="mr-2 h-4 w-4" /> : <Play className="mr-2 h-4 w-4" />}
                                    {campaignId ? "Resume broadcast" : "Start broadcast"}
                                </Button>
                            )}
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        {campaign && (
                            <div className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
                                <span className="font-medium">Status:</span>
                                <Badge variant={campaign.status === "running" ? "default" : campaign.status === "completed" ? "secondary" : "outline"}>{campaign.status}</Badge>
                                <span className="text-muted-foreground">{sentCount} sent · {failedCount} failed · {blockedCount} STOP blocked</span>
                                {sendingRecipient && <span className="text-muted-foreground">Sending to {sendingRecipient.number}…</span>}
                                {campaign.status === "paused_limit" && <span className="text-amber-600">Daily limit reached. Resume tomorrow.</span>}
                            </div>
                        )}
                        {visibleRecipients.length === 0 ? (
                            <p className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">Excel upload ke baad recipient preview yahan dikhega.</p>
                        ) : (
                            <div className="max-h-96 overflow-auto rounded-md border">
                                <table className="w-full text-left text-sm">
                                    <thead className="sticky top-0 bg-muted text-xs uppercase text-muted-foreground">
                                        <tr><th className="px-3 py-2">Number</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Rendered message</th>{campaign && <th className="px-3 py-2">Status</th>}</tr>
                                    </thead>
                                    <tbody>
                                        {visibleRecipients.slice(0, 100).map((recipient, index) => (
                                            <tr key={`${recipient.number}-${index}`} className="border-t align-top">
                                                <td className="whitespace-nowrap px-3 py-2 font-mono">{recipient.number}</td>
                                                <td className="px-3 py-2">{recipient.name || "—"}</td>
                                                <td className="max-w-sm whitespace-pre-wrap px-3 py-2">{template.replace(/\{name\}/gi, recipient.name || "there")}</td>
                                                {campaign && <td className="px-3 py-2"><StatusBadge status={recipient.status || "pending"} error={recipient.error} /></td>}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                {visibleRecipients.length > 100 && <p className="border-t px-3 py-2 text-xs text-muted-foreground">Preview mein pehle 100 recipients dikh rahe hain. CSV mein poori report milegi.</p>}
                            </div>
                        )}
                    </CardContent>
                </Card>

                {campaigns.length > 0 && (
                    <Card>
                        <CardHeader><CardTitle>Recent broadcasts</CardTitle><CardDescription>Ruke hue run ko select karke dobara chalayein; sent numbers skip rahenge.</CardDescription></CardHeader>
                        <CardContent className="space-y-2">
                            {campaigns.map((item) => (
                                <button key={item.id} onClick={() => loadCampaign(item.id)} className="flex w-full flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-left hover:bg-muted/50">
                                    <span className="font-mono text-xs">{item.id}</span>
                                    <span className="text-xs text-muted-foreground">{item._count.recipients} contacts · {new Date(item.createdAt).toLocaleString()}</span>
                                    <Badge variant="outline">{item.status}</Badge>
                                </button>
                            ))}
                        </CardContent>
                    </Card>
                )}
            </div>
        </SessionGuard>
    );
}

function CountBox({ label, value }: { label: string; value: number }) {
    return <div className="rounded-md border p-2 text-center"><div className="font-semibold">{value}</div><div className="text-[11px] text-muted-foreground">{label}</div></div>;
}

function StatusBadge({ status, error }: { status: string; error?: string | null }) {
    const icon = status === "sent" ? <CheckCircle2 className="mr-1 h-3 w-3" /> : status === "failed" ? <XCircle className="mr-1 h-3 w-3" /> : status === "sending" ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : status === "blocked" ? <AlertTriangle className="mr-1 h-3 w-3" /> : null;
    return <span title={error || undefined} className="inline-flex items-center"><Badge variant={status === "failed" ? "destructive" : status === "sent" ? "secondary" : "outline"}>{icon}{status}</Badge></span>;
}
