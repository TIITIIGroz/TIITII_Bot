const tmi = require('tmi.js');

const DISCORD_CHANNEL_ID = '1575507530585743440'; // Salon Discord cible
const TWITCH_CHANNEL = 'tiitii_groz';            // Chaîne Twitch à lire (en minuscules)

// Liste de bots Twitch à ignorer (en minuscules)
const IGNORED_TWITCH_BOTS = new Set([
    'streamelements',
    'nightbot',
    'streamlabs',
    'fossabot',
    'moobot',
    'wizebot',
    'soundalerts',
    'sery_bot'
]);

// Mots interdits à bloquer (en minuscules) — ajoute les tiens si besoin
const BLOCKED_WORDS = [
    // 'exemple_mot_interdit'
];

// Détecte les liens (http/https, www., ou domaines courants)
const LINK_REGEX = /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b(?:\/\S*)?/i;

const MESSAGE_SEPARATOR = '\n\n----------------------------------------------';

// Associe : twitchMessageId -> objet message Discord envoyé
const twitchToDiscordMessages = new Map();
const MAX_STORED_MESSAGES = 1000;

function isBotUser(username, tags) {
    const lower = (username || '').toLowerCase();
    if (!lower) return true;
    if (IGNORED_TWITCH_BOTS.has(lower)) return true;
    if (lower.endsWith('bot') || lower.endsWith('_bot')) return true;
    if (tags && tags.badges && tags.badges.bot) return true;
    return false;
}

function containsBadContent(text) {
    if (LINK_REGEX.test(text)) return true;

    const lowerText = text.toLowerCase();
    return BLOCKED_WORDS.some(word => word && lowerText.includes(word.toLowerCase()));
}

function rememberMessage(twitchMsgId, discordMessage) {
    if (!twitchMsgId || !discordMessage) return;

    twitchToDiscordMessages.set(twitchMsgId, discordMessage);

    // Évite que la mémoire grossisse à l'infini
    if (twitchToDiscordMessages.size > MAX_STORED_MESSAGES) {
        const oldestKey = twitchToDiscordMessages.keys().next().value;
        twitchToDiscordMessages.delete(oldestKey);
    }
}

module.exports = (client) => {
    const twitchClient = new tmi.Client({
        options: { debug: false },
        connection: {
            secure: true,
            reconnect: true
        },
        channels: [TWITCH_CHANNEL]
    });

    twitchClient.connect().catch(err => {
        console.error('❌ [TwitchChatReader] Erreur de connexion au tchat Twitch :', err);
    });

    twitchClient.on('connected', (addr, port) => {
        console.log(`📺 [TwitchChatReader] Connecté au tchat Twitch (#${TWITCH_CHANNEL}) sur ${addr}:${port}`);
    });

    // 1. Lecture des messages Twitch -> envoi sur Discord
    twitchClient.on('message', async (channel, tags, message, self) => {
        if (self) return;
        if (!message || !message.trim()) return;

        const rawUsername = tags['display-name'] || tags.username || 'Inconnu';
        const loginName = (tags.username || rawUsername).toLowerCase();

        // Ignore les bots
        if (isBotUser(loginName, tags)) return;

        // Ignore les liens et mauvaises choses
        if (containsBadContent(message)) return;

        // Échappe les underscores dans le pseudo pour garder le soulignement propre
        const cleanUsername = rawUsername.replace(/_/g, '\\_');

        // Anti-ping @everyone / @here + marge pour rester sous la limite de 2000 caractères Discord
        const safeMessage = message
            .replace(/@everyone/gi, '@\u200beveryone')
            .replace(/@here/gi, '@\u200bhere')
            .slice(0, 1850);

        try {
            const discordChannel = await client.channels.fetch(DISCORD_CHANNEL_ID).catch(() => null);
            if (!discordChannel) {
                console.warn(`⚠️ [TwitchChatReader] Salon Discord introuvable : ${DISCORD_CHANNEL_ID}`);
                return;
            }

            const formattedContent = `__${cleanUsername}__: ${safeMessage}${MESSAGE_SEPARATOR}`;
            const sentMessage = await discordChannel.send(formattedContent);

            // Sauvegarde l'ID Twitch pour pouvoir supprimer le message Discord si supprimé sur Twitch
            if (tags && tags.id) {
                rememberMessage(tags.id, sentMessage);
            }
        } catch (err) {
            console.error('❌ [TwitchChatReader] Erreur lors de l’envoi vers Discord :', err);
        }
    });

    // 2. Message supprimé sur Twitch -> suppression sur Discord
    twitchClient.on('messagedeleted', async (channel, username, deletedMessage, userstate) => {
        const deletedId = userstate && (userstate['target-msg-id'] || userstate.id);
        if (!deletedId) return;

        const discordMsg = twitchToDiscordMessages.get(deletedId);
        if (!discordMsg) return;

        twitchToDiscordMessages.delete(deletedId);
        await discordMsg.delete().catch(err => {
            console.error('❌ [TwitchChatReader] Impossible de supprimer le message côté Discord :', err);
        });
    });

    // 3. Purge / timeout / ban d'un utilisateur sur Twitch -> supprime ses messages récents mémorisés
    twitchClient.on('clearchat', async (channel, username) => {
        if (!username) {
            for (const [key, discordMsg] of twitchToDiscordMessages.entries()) {
                await discordMsg.delete().catch(() => {});
                twitchToDiscordMessages.delete(key);
            }
            return;
        }

        const targetLower = username.toLowerCase();
        for (const [key, discordMsg] of twitchToDiscordMessages.entries()) {
            const prefix = (discordMsg.content.split(':')[0] || '').trim();
            const normalizedPrefix = prefix.replace(/^__|__$/g, '').replace(/\\_/g, '_').toLowerCase();
            if (normalizedPrefix === targetLower) {
                await discordMsg.delete().catch(() => {});
                twitchToDiscordMessages.delete(key);
            }
        }
    });
};
