import 'dotenv/config';
import { tryParseBoolean, tryParseInt, tryParseString } from '#/util/TryParse.js';
import { WalkTriggerSetting } from '#/engine/entity/WalkTriggerSetting.js';

const NODE_PRODUCTION = tryParseBoolean(process.env.NODE_PRODUCTION, false);
export default {
    EASY_STARTUP: tryParseBoolean(process.env.EASY_STARTUP, false),
    WEBSITE_REGISTRATION: tryParseBoolean(process.env.WEBSITE_REGISTRATION, true),

    /// web server
    WEB_PORT: tryParseInt(process.env.WEB_PORT, process.platform === 'win32' || process.platform === 'darwin' ? 80 : 8888),
    WEB_ALLOWED_ORIGIN: tryParseString(process.env.WEB_ALLOWED_ORIGIN, ''),
    // trust cf-connecting-ip, only from loopback peers (local proxy behind a Cloudflare tunnel)
    WEB_TRUST_CF_IP: tryParseBoolean(process.env.WEB_TRUST_CF_IP, false),

    // management server: Prometheus metrics and the graceful-shutdown API (loopback by default)
    WEB_MANAGEMENT_PORT: tryParseInt(process.env.WEB_MANAGEMENT_PORT, 8898),
    WEB_MANAGEMENT_HOST: tryParseString(process.env.WEB_MANAGEMENT_HOST, '127.0.0.1'),

    /// game server
    ENGINE_REVISION: tryParseInt(process.env.ENGINE_REVISION, 377),
    // world id - offset by 9, so 1 = 10, 2 = 11, etc
    NODE_ID: tryParseInt(process.env.NODE_ID, 10),
    NODE_PORT: tryParseInt(process.env.NODE_PORT, 43594),
    // members content
    NODE_MEMBERS: tryParseBoolean(process.env.NODE_MEMBERS, true),
    // automatically upgrade accounts to members on successful login to a members world
    NODE_AUTO_SUBSCRIBE_MEMBERS: tryParseBoolean(process.env.NODE_AUTO_SUBSCRIBE_MEMBERS, true),
    // addxp multiplier
    NODE_XPRATE: tryParseInt(process.env.NODE_XPRATE, 1),
    // production mode!
    NODE_PRODUCTION,
    NODE_BUG_REPORT_PATH: tryParseString(process.env.NODE_BUG_REPORT_PATH, 'data/bug-reports.jsonl'),
    // UNKNOWN: engineering rate-limit default.
    NODE_BUG_REPORT_COOLDOWN_MS: tryParseInt(process.env.NODE_BUG_REPORT_COOLDOWN_MS, 60_000),
    NODE_SUBMIT_INPUT: tryParseBoolean(process.env.NODE_SUBMIT_INPUT, false),
    // Maximum approximate number of storage bytes allowed per single input tracking session.
    // It does not seem remotely possible to get near this amount under normal inputs.
    NODE_LIMIT_BYTES_PER_TRACKING_SESSION: tryParseInt(process.env.NODE_MAX_BYTES_PER_TRACKING_SESSION, 50_000),
    NODE_MINIMUM_WEALTH_VALUE_EVENT: tryParseInt(process.env.NODE_MINIMUM_WEALTH_VALUE_EVENT, 10),
    // extra debug info e.g. missing triggers
    NODE_DEBUG: tryParseBoolean(process.env.NODE_DEBUG, true),
    // measuring script execution
    NODE_DEBUG_PROFILE: tryParseBoolean(process.env.NODE_DEBUG_PROFILE, false),
    // doing headless bot testing!
    NODE_DEBUG_SOCKET: tryParseBoolean(process.env.NODE_DEBUG_SOCKET, false),
    /**
     * NODE_TRANSMIT_ALL_VARPS: send every varp to each player, including varps without content `transmit=yes`.
     * Defaults to false; explicitly enable to expose server-only state to bots/test cells or a production host.
     * Use only with clients on the matching served cache. The 377 `int[2000]` varp arrays
     * fit, but changed appended values index the smaller cached `VarpType` table in
     * `updateVarp` and can log out stale clients. At login, nonzero values differ from
     * the client's zero; zero values store silently.
     */
    NODE_TRANSMIT_ALL_VARPS: tryParseBoolean(process.env.NODE_TRANSMIT_ALL_VARPS, false),
    /**
     * NODE_TUTORIAL_SKIP: offer the tutorial skip.
     * Defaults to !NODE_PRODUCTION to preserve the previous gate; set true to opt in on production.
     */
    NODE_TUTORIAL_SKIP: tryParseBoolean(process.env.NODE_TUTORIAL_SKIP, !NODE_PRODUCTION),

    /**
     * NODE_PUBLIC_TEST: public test world extras (bank free-shop keepers, 0gp test shops).
     * Opt-in only: defaults to false whether or not NODE_PRODUCTION is set.
     */
    NODE_PUBLIC_TEST: tryParseBoolean(process.env.NODE_PUBLIC_TEST, false),

    /**
     * NODE_RANDOM_EVENTS: macro / random events (genie, MOM, swarm, skill macros, …).
     * Default **true** (authentic). Set **false** for isolation thrash / debugging only —
     * not a product authenticity claim. Gates `afk_event` readiness.
     */
    NODE_RANDOM_EVENTS: tryParseBoolean(process.env.NODE_RANDOM_EVENTS, true),
    // no server routefinding until 2009
    NODE_CLIENT_ROUTEFINDER: tryParseBoolean(process.env.NODE_CLIENT_ROUTEFINDER, true),
    // yellow-x walktriggers in osrs went from: in packet handler -> in player setup -> player movement
    // 0 = processed in packet handler. 1 = processed in player setup (client input). 2 = processed in player movement
    NODE_WALKTRIGGER_SETTING: tryParseInt(process.env.NODE_WALKTRIGGER_SETTING, WalkTriggerSetting.PLAYERPACKET),
    // separate save folder
    NODE_PROFILE: tryParseString(process.env.NODE_PROFILE, 'main'),
    // entities cap
    NODE_MAX_PLAYERS: tryParseInt(process.env.NODE_MAX_PLAYERS, 2047),
    NODE_MAX_CONNECTED: tryParseInt(process.env.NODE_MAX_CONNECTED, 1000),
    NODE_MAX_NPCS: tryParseInt(process.env.NODE_MAX_NPCS, 16383),
    NODE_DEBUGPROC_CHAR: tryParseString(process.env.NODE_DEBUGPROC_CHAR, '~'),
    NODE_WS_ONDEMAND: tryParseBoolean(process.env.NODE_WS_ONDEMAND, false),
    NODE_HOP_TIME: tryParseInt(process.env.NODE_MAX_NPCS, 45000), // 45s
    // limit login attempts
    NODE_RATELIMIT_ADDRESS_LOGIN: tryParseInt(process.env.NODE_RATELIMIT_ADDRESS_LOGIN, 30), // ip (60s)
    NODE_RATELIMIT_DEVICE_LOGIN: tryParseInt(process.env.NODE_RATELIMIT_DEVICE_LOGIN, 5), // uid+ip (15s)

    /// login server
    LOGIN_SERVER: tryParseBoolean(process.env.LOGIN_SERVER, false),
    LOGIN_HOST: tryParseString(process.env.LOGIN_HOST, 'localhost'),
    LOGIN_PORT: tryParseInt(process.env.LOGIN_PORT, 43500),

    /// friends server
    FRIEND_SERVER: tryParseBoolean(process.env.FRIEND_SERVER, false),
    FRIEND_HOST: tryParseString(process.env.FRIEND_HOST, 'localhost'),
    FRIEND_PORT: tryParseInt(process.env.FRIEND_PORT, 45099),

    /// logger server
    LOGGER_SERVER: tryParseBoolean(process.env.LOGGER_SERVER, false),
    LOGGER_HOST: tryParseString(process.env.LOGGER_HOST, 'localhost'),
    LOGGER_PORT: tryParseInt(process.env.LOGGER_PORT, 43501),

    /// database
    DB_BACKEND: tryParseString(process.env.DB_BACKEND, 'sqlite'),
    DB_HOST: tryParseString(process.env.DB_HOST, 'localhost'),
    DB_PORT: tryParseInt(process.env.DB_PORT, 3306),
    DB_USER: tryParseString(process.env.DB_USER, 'root'),
    DB_PASS: tryParseString(process.env.DB_PASS, 'password'),
    DB_NAME: tryParseString(process.env.DB_NAME, 'lostcity'),
    DB_LOGGER_HOST: tryParseString(process.env.DB_LOGGER_HOST, ''),
    DB_LOGGER_PORT: tryParseInt(process.env.DB_LOGGER_PORT, 0),
    DB_LOGGER_USER: tryParseString(process.env.DB_LOGGER_USER, ''),
    DB_LOGGER_PASS: tryParseString(process.env.DB_LOGGER_PASS, ''),
    DB_LOGGER_NAME: tryParseString(process.env.DB_LOGGER_NAME, ''),

    /// kysely
    KYSELY_VERBOSE: tryParseBoolean(process.env.KYSELY_VERBOSE, false),

    /// development
    BUILD_VERBOSE: tryParseBoolean(process.env.BUILD_VERBOSE, false),
    // auto-build on startup
    BUILD_STARTUP: tryParseBoolean(process.env.BUILD_STARTUP, false),
    // used to check if we're producing the original cache without edits
    BUILD_VERIFY: tryParseBoolean(process.env.BUILD_VERIFY, true),
    // used to keep some semblance of sanity in our folder structure
    BUILD_VERIFY_FOLDER: tryParseBoolean(process.env.BUILD_VERIFY_FOLDER, true),
    // used for unpacking/custom development
    BUILD_VERIFY_PACK: tryParseBoolean(process.env.BUILD_VERIFY_PACK, true),
    // used for unpacking/custom development
    BUILD_SRC_DIR: tryParseString(process.env.BUILD_SRC_DIR, '../content')
};
