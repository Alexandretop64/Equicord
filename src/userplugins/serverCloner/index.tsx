/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { HeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Divider } from "@components/Divider";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { CopyIcon } from "@components/Icons";
import { Paragraph } from "@components/Paragraph";
import { EquicordDevs } from "@utils/constants";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import { useForceUpdater } from "@utils/react";
import definePlugin, { OptionType } from "@utils/types";
import type { Guild, RenderModalProps, User } from "@vencord/discord-types";
import { GuildStore, IconUtils, Menu, Modal, openModal, PermissionsBits, PermissionStore, RestAPI, Select, SelectedGuildStore, showToast, useEffect, useMemo, useRef, UserStore, useState } from "@webpack/common";

const cl = classNameFactory("vc-server-cloner-");
const logger = new Logger("ServerCloner");

interface CloneOptions {
    guildSettings: boolean;
    icon: boolean;
    roles: boolean;
    clearRoles: boolean;
    channels: boolean;
    noDeleteChannels: boolean;
    permissions: boolean;
    emojis: boolean;
    embeds: boolean;
}

interface LogEntry {
    text: string;
    type: "ok" | "err" | "warn" | "info";
}

interface PermissionOverwrite {
    id: string;
    type: number;
    allow: string;
    deny: string;
}

interface RoleData {
    id: string;
    name: string;
    color: number;
    hoist: boolean;
    mentionable: boolean;
    managed: boolean;
    position: number;
    permissions: string;
}

interface ChannelData {
    id: string;
    name: string;
    type: number;
    position: number;
    parent_id?: string | null;
    topic?: string | null;
    nsfw?: boolean;
    bitrate?: number;
    user_limit?: number;
    rate_limit_per_user?: number;
    permission_overwrites?: PermissionOverwrite[];
}

interface EmojiData {
    id: string;
    name: string;
    animated: boolean;
}

interface EmbedData {
    type?: string;
    title?: string;
    description?: string;
    url?: string;
    color?: number;
    timestamp?: string;
    footer?: { text?: string; icon_url?: string; };
    author?: { name?: string; url?: string; icon_url?: string; };
    thumbnail?: { url?: string; };
    image?: { url?: string; };
    fields?: { name?: string; value?: string; inline?: boolean; }[];
}

interface MessageData {
    content?: string;
    author: { id: string; username: string; avatar?: string | null; bot?: boolean; };
    embeds?: EmbedData[];
}

interface WebhookData {
    id: string;
    token: string;
}

const CATEGORY = 4;
const DEFAULT_OPTIONS: CloneOptions = {
    guildSettings: true,
    icon: true,
    roles: true,
    clearRoles: true,
    channels: true,
    noDeleteChannels: false,
    permissions: true,
    emojis: true,
    embeds: true
};

const SWITCHES: { key: keyof CloneOptions; label: string; }[] = [
    { key: "guildSettings", label: "Server settings" },
    { key: "icon", label: "Icon" },
    { key: "roles", label: "Roles" },
    { key: "clearRoles", label: "Delete existing roles" },
    { key: "channels", label: "Channels" },
    { key: "noDeleteChannels", label: "Keep existing channels" },
    { key: "permissions", label: "Permissions" },
    { key: "emojis", label: "Emojis" },
    { key: "embeds", label: "Bot embeds" }
];

let running = false;
let cancelled = false;
let progress = 0;
let logs: LogEntry[] = [];
const listeners = new Set<() => void>();

function update(patch: { running?: boolean; progress?: number; logs?: LogEntry[]; }) {
    if (patch.running !== undefined) running = patch.running;
    if (patch.progress !== undefined) progress = patch.progress;
    if (patch.logs !== undefined) logs = patch.logs;
    listeners.forEach(fn => fn());
}

function log(text: string, type: LogEntry["type"] = "info") {
    update({ logs: [...logs, { text, type }] });
}

function errorMessage(e: unknown) {
    return e instanceof Error ? e.message : String(e);
}

async function api<T>(method: "get" | "post" | "patch" | "del", url: string, body?: Exclude<Parameters<typeof RestAPI.post>[0], string>["body"], query?: Record<string, string>) {
    const res = await RestAPI[method]({ url, body, query });
    return res.body as T;
}

function canManage(guildId: string) {
    const guild = GuildStore.getGuild(guildId);
    if (!guild) return false;
    return guild.ownerId === UserStore.getCurrentUser().id || PermissionStore.can(PermissionsBits.ADMINISTRATOR, guild);
}

async function toDataUrl(url: string) {
    const blob = await fetch(url).then(r => r.blob());
    return new Promise<string>(resolve => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result));
        reader.readAsDataURL(blob);
    });
}

function mapOverwrites(overwrites: PermissionOverwrite[], roleMap: Map<string, string>) {
    return overwrites
        .filter(o => roleMap.has(o.id))
        .map(o => ({ ...o, id: roleMap.get(o.id) }));
}

function cleanEmbed(e: EmbedData) {
    const embed: EmbedData = {};
    if (e.title) embed.title = e.title;
    if (e.description) embed.description = e.description;
    if (e.url) embed.url = e.url;
    if (e.color != null) embed.color = e.color;
    if (e.timestamp) embed.timestamp = e.timestamp;
    if (e.footer?.text) embed.footer = { text: e.footer.text, icon_url: e.footer.icon_url };
    if (e.author?.name) embed.author = { name: e.author.name, url: e.author.url, icon_url: e.author.icon_url };
    if (e.thumbnail?.url) embed.thumbnail = { url: e.thumbnail.url };
    if (e.image?.url) embed.image = { url: e.image.url };
    if (e.fields?.length) embed.fields = e.fields.map(f => ({ name: f.name || "​", value: f.value || "​", inline: f.inline ?? false }));
    return embed;
}

async function cloneSettings(source: Guild, targetId: string) {
    log("Copying server settings...");
    const patch = {
        name: source.name,
        description: source.description || undefined,
        verification_level: source.verificationLevel,
        default_message_notifications: source.defaultMessageNotifications,
        explicit_content_filter: source.explicitContentFilter,
        afk_timeout: source.afkTimeout
    };
    await api("patch", `/guilds/${targetId}`, patch);
    log("Server settings copied.", "ok");
}

async function cloneIcon(source: Guild, targetId: string) {
    log("Copying server icon...");
    const url = IconUtils.getGuildIconURL({ id: source.id, icon: source.icon, size: 512 });
    if (!url) throw new Error("This server has no icon.");
    await api("patch", `/guilds/${targetId}`, { icon: await toDataUrl(url) });
    log("Icon copied.", "ok");
}

async function cloneRoles(sourceId: string, targetId: string, options: CloneOptions) {
    log("Copying roles...");
    const roleMap = new Map<string, string>();
    const sourceRoles = await api<RoleData[]>("get", `/guilds/${sourceId}/roles`);
    let targetRoles = await api<RoleData[]>("get", `/guilds/${targetId}/roles`);

    if (options.clearRoles) {
        log("Deleting existing roles in the target server...", "warn");
        for (const role of targetRoles) {
            if (role.id === targetId || role.managed) continue;
            try {
                await api("del", `/guilds/${targetId}/roles/${role.id}`);
            } catch (e) {
                logger.warn(`Could not delete role ${role.name}`, e);
            }
            await sleep(300);
        }
        targetRoles = await api<RoleData[]>("get", `/guilds/${targetId}/roles`);
    }

    const everyoneSource = sourceRoles.find(r => r.id === sourceId);
    const everyoneTarget = targetRoles.find(r => r.id === targetId);
    if (everyoneSource && everyoneTarget) {
        roleMap.set(everyoneSource.id, everyoneTarget.id);
        if (options.permissions) {
            try {
                await api("patch", `/guilds/${targetId}/roles/${everyoneTarget.id}`, { permissions: everyoneSource.permissions });
            } catch (e) {
                logger.warn("Could not copy @everyone permissions", e);
            }
        }
    }

    const sorted = sourceRoles.filter(r => r.id !== sourceId).sort((a, b) => b.position - a.position);
    const positions: { id: string; position: number; }[] = [];
    for (const role of sorted) {
        try {
            const created = await api<RoleData>("post", `/guilds/${targetId}/roles`, {
                name: role.name,
                color: role.color,
                hoist: role.hoist,
                mentionable: role.mentionable,
                permissions: options.permissions ? role.permissions : undefined
            });
            roleMap.set(role.id, created.id);
            positions.push({ id: created.id, position: role.position });
            log(`  Role created: ${role.name}`, "ok");
        } catch (e) {
            log(`  Role error "${role.name}": ${errorMessage(e)}`, "err");
        }
        await sleep(300);
    }

    if (positions.length) {
        try {
            await api("patch", `/guilds/${targetId}/roles`, positions);
        } catch (e) {
            log(`  Could not reorder roles: ${errorMessage(e)}`, "warn");
        }
    }
    log(`${sorted.length} roles processed.`, "ok");
    return roleMap;
}

async function cloneChannels(sourceId: string, targetId: string, options: CloneOptions, roleMap: Map<string, string>) {
    log("Copying channels...");
    const channelMap = new Map<string, string>();
    const sourceChannels = await api<ChannelData[]>("get", `/guilds/${sourceId}/channels`);
    const byPosition = (a: ChannelData, b: ChannelData) => a.position - b.position;
    const categories = sourceChannels.filter(c => c.type === CATEGORY).sort(byPosition);
    const others = sourceChannels.filter(c => c.type !== CATEGORY).sort(byPosition);

    if (!options.noDeleteChannels) {
        const existing = await api<ChannelData[]>("get", `/guilds/${targetId}/channels`);
        for (const ch of existing) {
            try {
                await api("del", `/channels/${ch.id}`);
            } catch (e) {
                logger.warn(`Could not delete channel ${ch.name}`, e);
            }
            await sleep(300);
        }
        log("Existing channels deleted.", "warn");
    }

    for (const ch of [...categories, ...others]) {
        if (cancelled) break;
        try {
            const parent = ch.parent_id ? channelMap.get(ch.parent_id) : undefined;
            const created = await api<ChannelData>("post", `/guilds/${targetId}/channels`, {
                name: ch.name,
                type: ch.type,
                position: ch.position,
                topic: ch.topic ?? undefined,
                nsfw: ch.nsfw ?? false,
                bitrate: ch.bitrate,
                user_limit: ch.user_limit,
                rate_limit_per_user: ch.rate_limit_per_user,
                parent_id: parent,
                permission_overwrites: options.permissions && ch.permission_overwrites?.length
                    ? mapOverwrites(ch.permission_overwrites, roleMap)
                    : undefined
            });
            channelMap.set(ch.id, created.id);
            log(ch.type === CATEGORY ? `  Category created: ${ch.name}` : `  Channel created: #${ch.name}`, "ok");
        } catch (e) {
            log(`  Channel error "${ch.name}": ${errorMessage(e)}`, "err");
        }
        await sleep(500);
    }
    log(`${sourceChannels.length} channels processed.`, "ok");
    return channelMap;
}

async function cloneEmojis(sourceId: string, targetId: string) {
    log("Copying emojis...");
    const emojis = await api<EmojiData[]>("get", `/guilds/${sourceId}/emojis`);
    let count = 0;
    for (const emoji of emojis) {
        if (cancelled) break;
        try {
            const url = IconUtils.getEmojiURL({ id: emoji.id, animated: emoji.animated, size: 128 });
            await api("post", `/guilds/${targetId}/emojis`, { name: emoji.name, image: await toDataUrl(url), roles: [] });
            count++;
            log(`  Emoji copied: ${emoji.name} (${count}/${emojis.length})`, "ok");
        } catch (e) {
            log(`  Emoji error "${emoji.name}": ${errorMessage(e)}`, "err");
        }
        await sleep(3000);
    }
    log(`${count}/${emojis.length} emojis copied.`, "ok");
}

async function cloneEmbeds(channelMap: Map<string, string>) {
    log("Copying bot embeds...");
    let count = 0;
    for (const [sourceChId, targetChId] of channelMap) {
        if (cancelled) break;
        try {
            const messages = await api<MessageData[]>("get", `/channels/${sourceChId}/messages`, undefined, { limit: "100" });
            const botMessages = messages.filter(m => m.author.bot && m.embeds?.length);
            if (!botMessages.length) continue;

            const webhook = await api<WebhookData>("post", `/channels/${targetChId}/webhooks`, { name: "ServerCloner" });
            for (const msg of botMessages) {
                if (cancelled) break;
                const embeds = (msg.embeds ?? [])
                    .filter(e => e.type === "rich" || e.title || e.description || e.fields?.length)
                    .map(cleanEmbed);
                if (!embeds.length) continue;
                try {
                    await api("post", `/webhooks/${webhook.id}/${webhook.token}`, {
                        username: msg.author.username,
                        avatar_url: msg.author.avatar
                            ? IconUtils.getUserAvatarURL({ id: msg.author.id, avatar: msg.author.avatar } as User)
                            : undefined,
                        content: msg.content || undefined,
                        embeds
                    }, { wait: "true" });
                    count++;
                } catch (e) {
                    log(`  Embed error: ${errorMessage(e)}`, "err");
                }
                await sleep(800);
            }
            await api("del", `/webhooks/${webhook.id}`);
        } catch (e) {
            log(`  Could not copy embeds from channel ${sourceChId}: ${errorMessage(e)}`, "err");
        }
        await sleep(300);
    }
    log(`${count} embed messages copied.`, "ok");
}

async function cloneServer(sourceId: string, targetId: string, options: CloneOptions) {
    const source = GuildStore.getGuild(sourceId);
    if (!source) return log("Source server not found.", "err");

    cancelled = false;
    const steps: [boolean, string, () => Promise<unknown>][] = [];
    let roleMap = new Map<string, string>();
    let channelMap = new Map<string, string>();

    steps.push([options.guildSettings, "Settings", () => cloneSettings(source, targetId)]);
    steps.push([options.icon && !!source.icon, "Icon", () => cloneIcon(source, targetId)]);
    steps.push([options.roles, "Roles", async () => { roleMap = await cloneRoles(sourceId, targetId, options); }]);
    steps.push([options.channels, "Channels", async () => { channelMap = await cloneChannels(sourceId, targetId, options, roleMap); }]);
    steps.push([options.emojis, "Emojis", () => cloneEmojis(sourceId, targetId)]);
    steps.push([options.embeds && options.channels, "Embeds", () => cloneEmbeds(channelMap)]);

    const active = steps.filter(([enabled]) => enabled);
    log(`Cloning "${source.name}" into the target server...`);

    for (const [i, [, name, run]] of active.entries()) {
        if (cancelled) break;
        try {
            await run();
        } catch (e) {
            log(`${name} error: ${errorMessage(e)}`, "err");
        }
        update({ progress: Math.round(((i + 1) / active.length) * 100) });
        log(`── ${name} finished (${i + 1}/${active.length})`);
        await sleep(500);
    }

    if (cancelled) {
        log("Cloning cancelled.", "warn");
        showToast({ text: "Cloning cancelled.", variant: "critical" });
    } else {
        update({ progress: 100 });
        log("Cloning finished.");
        showToast({ text: "Server cloning finished.", variant: "success" });
    }
}

function ServerClonerUI({ initialSourceId = "" }: { initialSourceId?: string; }) {
    const [sourceId, setSourceId] = useState(initialSourceId);
    const [targetId, setTargetId] = useState("");
    const [options, setOptions] = useState(DEFAULT_OPTIONS);
    const logRef = useRef<HTMLDivElement>(null);
    const forceUpdate = useForceUpdater();

    useEffect(() => {
        listeners.add(forceUpdate);
        return () => void listeners.delete(forceUpdate);
    }, []);

    useEffect(() => {
        logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
    }, [logs.length]);

    const guilds = useMemo(() => Object.values(GuildStore.getGuilds())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(g => ({ label: g.name, value: g.id })), []);
    const adminGuilds = useMemo(() => guilds.filter(g => canManage(g.value)), [guilds]);

    async function start() {
        if (running) return;
        if (sourceId === targetId) return log("Source and target can't be the same server.", "err");
        update({ running: true, progress: 0, logs: [] });
        try {
            await cloneServer(sourceId, targetId, options);
        } catch (e) {
            log(`Cloning failed: ${errorMessage(e)}`, "err");
        }
        update({ running: false });
    }

    function stop() {
        cancelled = true;
        log("Cancelling after the current step...", "warn");
    }

    return (
        <div className={cl("root")}>
            <Heading>Source server</Heading>
            <Select
                options={guilds}
                placeholder="Choose a server..."
                isSelected={v => v === sourceId}
                select={setSourceId}
                serialize={String}
            />

            <Heading>Target server (admin required)</Heading>
            {adminGuilds.length === 0
                ? <Paragraph className={cl("danger")}>You don't have admin permissions in any server.</Paragraph>
                : <Select
                    options={adminGuilds}
                    placeholder="Choose a server..."
                    isSelected={v => v === targetId}
                    select={setTargetId}
                    serialize={String}
                />}

            <Divider />

            <Heading>Cloning options</Heading>
            <div className={cl("options")}>
                {SWITCHES.map(({ key, label }) => (
                    <FormSwitch
                        key={key}
                        title={label}
                        value={options[key]}
                        onChange={v => setOptions(prev => ({ ...prev, [key]: v }))}
                        disabled={running}
                        hideBorder
                    />
                ))}
            </div>

            <Divider />

            <div className={cl("actions")}>
                <Button className={cl("start")} disabled={!sourceId || !targetId || running} onClick={start}>
                    {running ? "Cloning..." : "Start cloning"}
                </Button>
                {running && <Button variant="dangerPrimary" onClick={stop}>Stop</Button>}
            </div>

            {running && (
                <div className={cl("progress")}>
                    <div className={cl("progress-fill")} style={{ width: `${progress}%` }} />
                </div>
            )}

            {logs.length > 0 && (
                <div className={cl("log")} ref={logRef}>
                    {logs.map((l, i) => <div key={i} className={cl("log-" + l.type)}>{l.text}</div>)}
                </div>
            )}
        </div>
    );
}

function ServerClonerModal({ guildId, ...props }: RenderModalProps & { guildId: string; }) {
    return (
        <Modal {...props} size="lg" title="Server Cloner">
            <ServerClonerUI initialSourceId={guildId} />
        </Modal>
    );
}

const guildContextMenuPatch: NavContextMenuPatchCallback = (children, { guild }: { guild?: Guild; }) => {
    if (!guild) return;
    children.push(
        <Menu.MenuItem
            id="vc-server-cloner"
            label="Server Cloner"
            action={() => openModal(props => <ServerClonerModal {...props} guildId={guild.id} />)}
        />
    );
};

function ServerClonerButton() {
    return (
        <HeaderBarButton
            icon={CopyIcon}
            tooltip="Server Cloner"
            onClick={() => openModal(props => <ServerClonerModal {...props} guildId={SelectedGuildStore.getGuildId() ?? ""} />)}
        />
    );
}

const settings = definePluginSettings({
    cloner: {
        type: OptionType.COMPONENT,
        component: () => <ServerClonerUI />
    }
});

export default definePlugin({
    name: "ServerCloner",
    description: "Clones a server's settings, roles, channels, emojis and bot embeds into a server where you're an admin.",
    authors: [EquicordDevs.nightcord],
    settings,
    headerBarButton: {
        icon: CopyIcon,
        render: ServerClonerButton
    },
    contextMenus: {
        "guild-context": guildContextMenuPatch
    }
});
