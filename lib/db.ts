import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import { normalizeFactionName } from "@/lib/text";

const DATA_DIR = path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "warhammer.db");

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

let db: Database.Database;

function getDb(): Database.Database {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    initSchema();
  }
  return db;
}

function initSchema() {
  const database = db;

  database.exec(`
    CREATE TABLE IF NOT EXISTS units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      faction TEXT,
      wahapedia_url TEXT,
      quantity INTEGER DEFAULT 1,
      stats_json TEXT,
      stats_fetched_at INTEGER,
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS armies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      point_limit INTEGER DEFAULT 2000,
      created_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS army_units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      army_id INTEGER REFERENCES armies(id) ON DELETE CASCADE,
      unit_id INTEGER REFERENCES units(id),
      model_count INTEGER DEFAULT 1,
      custom_points INTEGER
    );

    CREATE TABLE IF NOT EXISTS matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      army_id INTEGER REFERENCES armies(id),
      opponent TEXT,
      started_at INTEGER,
      ended_at INTEGER,
      cp_start INTEGER DEFAULT 0,
      cp_current INTEGER DEFAULT 0,
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS match_units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id INTEGER REFERENCES matches(id) ON DELETE CASCADE,
      army_unit_id INTEGER REFERENCES army_units(id),
      unit_name TEXT,
      max_wounds INTEGER,
      current_wounds INTEGER,
      is_destroyed INTEGER DEFAULT 0
    );
  `);

  // Army squads table
  database.exec(`
    CREATE TABLE IF NOT EXISTS army_squads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      army_id INTEGER NOT NULL REFERENCES armies(id) ON DELETE CASCADE,
      name TEXT NOT NULL
    );
  `);

  // Migrate army_units: add squad_id if missing
  const auCols = database.pragma("table_info(army_units)") as { name: string }[];
  if (!auCols.find((c) => c.name === "squad_id")) {
    database.exec(`ALTER TABLE army_units ADD COLUMN squad_id INTEGER REFERENCES army_squads(id) ON DELETE SET NULL`);
  }
  if (!auCols.find((c) => c.name === "selected_weapons")) {
    database.exec(`ALTER TABLE army_units ADD COLUMN selected_weapons TEXT`);
  }
  if (!auCols.find((c) => c.name === "label")) {
    database.exec(`ALTER TABLE army_units ADD COLUMN label TEXT`);
  }

  // Migrate matches: add VP, round, phase columns if missing
  const mCols = database.pragma("table_info(matches)") as { name: string }[];
  if (!mCols.find((c) => c.name === "vp")) {
    database.exec(`ALTER TABLE matches ADD COLUMN vp INTEGER DEFAULT 0`);
  }
  if (!mCols.find((c) => c.name === "vp_opponent")) {
    database.exec(`ALTER TABLE matches ADD COLUMN vp_opponent INTEGER DEFAULT 0`);
  }
  if (!mCols.find((c) => c.name === "round")) {
    database.exec(`ALTER TABLE matches ADD COLUMN round INTEGER DEFAULT 1`);
  }
  if (!mCols.find((c) => c.name === "phase")) {
    database.exec(`ALTER TABLE matches ADD COLUMN phase TEXT DEFAULT 'Command'`);
  }
  if (!mCols.find((c) => c.name === "active_player")) {
    database.exec(`ALTER TABLE matches ADD COLUMN active_player TEXT DEFAULT 'mine'`);
  }
  // 'win' | 'loss' | 'draw', set when the match is ended. NULL for active
  // matches and for ones ended before results were recorded.
  if (!mCols.find((c) => c.name === "result")) {
    database.exec(`ALTER TABLE matches ADD COLUMN result TEXT`);
  }
  // Who is playing the match. Usually the army's owner, but anyone an army is
  // shared with can also run a match with it, and that match is theirs alone.
  // Older matches predate this column; they belong to the army's owner.
  if (!mCols.find((c) => c.name === "user_id")) {
    database.exec(`ALTER TABLE matches ADD COLUMN user_id INTEGER REFERENCES users(id)`);
    database.exec(`UPDATE matches SET user_id = (SELECT a.user_id FROM armies a WHERE a.id = matches.army_id) WHERE user_id IS NULL`);
  }

  // Migrate armies: add faction if missing
  const armyCols = database.pragma("table_info(armies)") as { name: string }[];
  if (!armyCols.find((c) => c.name === "faction")) {
    database.exec(`ALTER TABLE armies ADD COLUMN faction TEXT`);
  }

  // Migrate army_units: add detachment if missing
  if (!auCols.find((c) => c.name === "detachment")) {
    database.exec(`ALTER TABLE army_units ADD COLUMN detachment TEXT`);
  }
  if (!auCols.find((c) => c.name === "selected_drones")) {
    database.exec(`ALTER TABLE army_units ADD COLUMN selected_drones TEXT`);
  }

  // Users, sessions, invite codes
  database.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      email TEXT,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      created_at INTEGER,
      expires_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS invite_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      created_by INTEGER NOT NULL REFERENCES users(id),
      used_by INTEGER REFERENCES users(id),
      used_at INTEGER,
      created_at INTEGER
    );
  `);

  // Documents + sharing
  database.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      stored_filename TEXT NOT NULL,
      mimetype TEXT NOT NULL,
      size INTEGER NOT NULL,
      uploaded_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS document_shares (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      shared_with INTEGER REFERENCES users(id) ON DELETE CASCADE,
      shared_by INTEGER NOT NULL REFERENCES users(id),
      shared_at INTEGER NOT NULL
    );

    -- Documents pinned to an army, surfaced first in the match page's Docs panel
    CREATE TABLE IF NOT EXISTS army_documents (
      army_id INTEGER NOT NULL REFERENCES armies(id) ON DELETE CASCADE,
      document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      pinned_at INTEGER NOT NULL,
      PRIMARY KEY (army_id, document_id)
    );
  `);

  // Migrate users: add archived if missing
  const userCols = database.pragma("table_info(users)") as { name: string }[];
  if (!userCols.find((c) => c.name === "archived")) {
    database.exec(`ALTER TABLE users ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`);
  }

  // Migrate units + armies: add user_id and detachment
  const uCols = database.pragma("table_info(units)") as { name: string }[];
  if (!uCols.find((c) => c.name === "user_id")) {
    database.exec(`ALTER TABLE units ADD COLUMN user_id INTEGER REFERENCES users(id)`);
  }
  if (!uCols.find((c) => c.name === "detachment")) {
    database.exec(`ALTER TABLE units ADD COLUMN detachment TEXT`);
  }
  // datasheet_url: the page the stored stats_json was actually scraped from.
  // When it differs from the unit's current (resolved) link the stored
  // datasheet is outdated and the collection page re-fetches it. Backfilled
  // from wahapedia_url BEFORE the edition rewrite below, so units scraped
  // from a wh40k10ed page keep that origin and get flagged.
  if (!uCols.find((c) => c.name === "datasheet_url")) {
    database.exec(`ALTER TABLE units ADD COLUMN datasheet_url TEXT`);
    database.exec(`UPDATE units SET datasheet_url = wahapedia_url WHERE stats_json IS NOT NULL AND wahapedia_url IS NOT NULL`);
  }
  // datasheet_hash: the catalog content_hash of that datasheet when it was
  // scraped. Wahapedia rewrites pages in place (Space Marines' whole range moved
  // to 11th-edition rules at the same URLs), so a matching URL alone doesn't
  // mean the stored stats are current. NULL (never recorded) counts as outdated.
  if (!uCols.find((c) => c.name === "datasheet_hash")) {
    database.exec(`ALTER TABLE units ADD COLUMN datasheet_hash TEXT`);
  }
  // Rewrite old-edition unit links to 11th edition (same rule as
  // normalizeWahapediaUrl). Units pasted from a wh40k10ed page otherwise
  // re-scrape the old datasheet on every refresh while the points (MFM)
  // update.
  database.exec(`
    UPDATE units SET wahapedia_url = REPLACE(REPLACE(wahapedia_url, '/wh40k10ed/', '/wh40k11ed/'), '/wh40k9ed/', '/wh40k11ed/')
    WHERE wahapedia_url LIKE '%/wh40k10ed/%' OR wahapedia_url LIKE '%/wh40k9ed/%'
  `);
  if (!armyCols.find((c) => c.name === "user_id")) {
    database.exec(`ALTER TABLE armies ADD COLUMN user_id INTEGER REFERENCES users(id)`);
  }

  // Detachment Points system: factions, battle sizes, detachments, enhancements, stratagems
  database.exec(`
    CREATE TABLE IF NOT EXISTS factions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      wahapedia_url TEXT NOT NULL,
      synced_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS battle_sizes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      points INTEGER NOT NULL,
      dp_budget INTEGER NOT NULL,
      enhancement_limit INTEGER NOT NULL
    );

    -- Every datasheet in the game, from Wahapedia's bulk export. Global reference
    -- data used by the collection's "browse catalog" add flow. Populated lazily
    -- (lib/catalog.ts) and refreshable from the Admin page.
    CREATE TABLE IF NOT EXISTS catalog_units (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      faction TEXT NOT NULL,
      wahapedia_url TEXT NOT NULL,
      legend TEXT,
      synced_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS detachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      faction_id INTEGER NOT NULL REFERENCES factions(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      dp_cost INTEGER NOT NULL DEFAULT 1,
      unique_tag TEXT,
      force_disposition TEXT,
      rule_name TEXT,
      rule_text TEXT,
      UNIQUE(faction_id, name)
    );

    CREATE TABLE IF NOT EXISTS enhancements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      detachment_id INTEGER NOT NULL REFERENCES detachments(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      points INTEGER NOT NULL DEFAULT 0,
      description TEXT
    );

    CREATE TABLE IF NOT EXISTS stratagems (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL CHECK(scope IN ('core','faction','detachment')),
      faction_id INTEGER REFERENCES factions(id) ON DELETE CASCADE,
      detachment_id INTEGER REFERENCES detachments(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      cp TEXT,
      type TEXT,
      legend TEXT,
      when_text TEXT,
      target_text TEXT,
      effect_text TEXT,
      restrictions TEXT
    );

    CREATE TABLE IF NOT EXISTS army_detachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      army_id INTEGER NOT NULL REFERENCES armies(id) ON DELETE CASCADE,
      detachment_id INTEGER NOT NULL REFERENCES detachments(id),
      UNIQUE(army_id, detachment_id)
    );

    CREATE TABLE IF NOT EXISTS army_shares (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      army_id INTEGER NOT NULL REFERENCES armies(id) ON DELETE CASCADE,
      shared_with INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      shared_by INTEGER NOT NULL REFERENCES users(id),
      shared_at INTEGER NOT NULL,
      UNIQUE(army_id, shared_with)
    );
  `);

  // Seed known battle sizes (source: wahapedia.ru/wh40k11ed/the-rules/core-rules/ #Select-Battle-Size)
  database.exec(`
    INSERT OR IGNORE INTO battle_sizes (name, points, dp_budget, enhancement_limit)
    VALUES ('Incursion', 1000, 2, 2), ('Strike Force', 2000, 3, 4);
  `);

  // Migrate armies: link to a synced faction (legacy free-text 'faction' column stays for fallback)
  if (!armyCols.find((c) => c.name === "faction_id")) {
    database.exec(`ALTER TABLE armies ADD COLUMN faction_id INTEGER REFERENCES factions(id)`);
  }

  // Migrate armies: opaque token for a no-login public share link (NULL = disabled)
  if (!armyCols.find((c) => c.name === "public_token")) {
    database.exec(`ALTER TABLE armies ADD COLUMN public_token TEXT`);
  }
  database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_armies_public_token ON armies(public_token)`);

  // Migrate armies: the Chapter declared for this army (e.g. "Dark Angels"),
  // meaningful only when `faction` has Chapters (see lib/chapters.ts).
  // NULL = no Chapter declared — only generic detachments are available.
  if (!armyCols.find((c) => c.name === "chapter")) {
    database.exec(`ALTER TABLE armies ADD COLUMN chapter TEXT`);
  }

  // Migrate army_units: replace free-text detachment with a real FK
  if (!auCols.find((c) => c.name === "detachment_id")) {
    database.exec(`ALTER TABLE army_units ADD COLUMN detachment_id INTEGER REFERENCES detachments(id)`);
  }

  // Migrate army_units: the detachment enhancement assigned to this (CHARACTER) unit
  if (!auCols.find((c) => c.name === "enhancement_id")) {
    database.exec(`ALTER TABLE army_units ADD COLUMN enhancement_id INTEGER REFERENCES enhancements(id)`);
  }

  // Migrate army_units: user's choice to promote this unit to CHARACTER under
  // a detachment rule that grants it (e.g. Headhunter Task Force's Tank Ace
  // vehicles) — see lib/detachmentCharacters.ts. Only has an effect while
  // that detachment is actually selected on the army; left set if the
  // detachment is later removed so re-adding it doesn't lose the choice.
  if (!auCols.find((c) => c.name === "is_detachment_character")) {
    database.exec(`ALTER TABLE army_units ADD COLUMN is_detachment_character INTEGER DEFAULT 0`);
  }

  // match_units.is_benched: superseded — originally snapshotted at match
  // creation (1 when a Support character had no squad, so couldn't act),
  // but that meant fixing the squad assignment in the army builder never
  // un-benched an already-running match. "Benched" is now computed live
  // on the match page instead (app/match/[id]/page.tsx's isUnitBenched,
  // off army_units.squad_id/stats_json — both already joined live on every
  // match fetch), so grouping the unit correctly takes effect immediately.
  // Column kept for old rows / any code still reading it; nothing writes
  // it any more.
  const matchUnitCols = database.pragma("table_info(match_units)") as { name: string }[];
  if (!matchUnitCols.find((c) => c.name === "is_benched")) {
    database.exec(`ALTER TABLE match_units ADD COLUMN is_benched INTEGER DEFAULT 0`);
  }

  // Migrate factions: army-wide rule (e.g. T'au's "For the Greater Good"), shown regardless
  // of which detachment(s) are selected.
  const factionCols = database.pragma("table_info(factions)") as { name: string }[];
  if (!factionCols.find((c) => c.name === "army_rule_name")) {
    database.exec(`ALTER TABLE factions ADD COLUMN army_rule_name TEXT`);
  }
  if (!factionCols.find((c) => c.name === "army_rule_text")) {
    database.exec(`ALTER TABLE factions ADD COLUMN army_rule_text TEXT`);
  }
  // `chapter_of`: leftover from an earlier version of the Chapter feature
  // that modeled each Chapter (e.g. "Dark Angels") as its own synthetic
  // `factions` row. Superseded by `armies.chapter` — a Chapter is now an
  // attribute of a Space Marines army, not a faction of its own (see
  // lib/chapters.ts). Column kept (nothing will populate it again) so any
  // existing synthetic rows can still be found and cleaned up below.
  if (!factionCols.find((c) => c.name === "chapter_of")) {
    database.exec(`ALTER TABLE factions ADD COLUMN chapter_of TEXT`);
  }
  const chapterFactionRows = database
    .prepare("SELECT id, name, chapter_of FROM factions WHERE chapter_of IS NOT NULL")
    .all() as { id: number; name: string; chapter_of: string }[];
  for (const row of chapterFactionRows) {
    const parent = database.prepare("SELECT id, name FROM factions WHERE name = ?").get(row.chapter_of) as
      | { id: number; name: string }
      | undefined;
    // Any army still pointing at the synthetic chapter faction moves back to
    // the real parent faction, with the chapter name preserved on the army.
    database
      .prepare("UPDATE armies SET faction_id = ?, faction = ?, chapter = ? WHERE faction_id = ?")
      .run(parent?.id ?? null, parent?.name ?? null, row.name, row.id);

    // The chapter's detachments are about to be deleted. Three columns
    // reference detachments/enhancements with no ON DELETE clause
    // (army_detachments.detachment_id, army_units.detachment_id,
    // army_units.enhancement_id) — deleting out from under a live reference
    // throws a foreign-key violation and aborts (foreign_keys = ON), so every
    // real army's picks are remapped to the same-named row under the real
    // parent faction first (the parent is always synced before a chapter is
    // usable, so a match should always exist; fall back to clearing the
    // pick, never to crashing, if one somehow doesn't).
    const oldDetachments = parent
      ? (database.prepare("SELECT id, name FROM detachments WHERE faction_id = ?").all(row.id) as { id: number; name: string }[])
      : [];
    for (const oldD of oldDetachments) {
      const newD = database.prepare("SELECT id FROM detachments WHERE faction_id = ? AND name = ?").get(parent!.id, oldD.name) as
        | { id: number }
        | undefined;

      const oldEnhancements = database.prepare("SELECT id, name FROM enhancements WHERE detachment_id = ?").all(oldD.id) as { id: number; name: string }[];
      for (const oldE of oldEnhancements) {
        const newE = newD
          ? (database.prepare("SELECT id FROM enhancements WHERE detachment_id = ? AND name = ?").get(newD.id, oldE.name) as { id: number } | undefined)
          : undefined;
        database.prepare("UPDATE army_units SET enhancement_id = ? WHERE enhancement_id = ?").run(newE?.id ?? null, oldE.id);
      }

      database.prepare("UPDATE army_units SET detachment_id = ? WHERE detachment_id = ?").run(newD?.id ?? null, oldD.id);

      if (newD) {
        // UNIQUE(army_id, detachment_id): repoint each army's link, but drop
        // it instead if that army already has the new detachment picked too.
        const linkedArmies = database.prepare("SELECT army_id FROM army_detachments WHERE detachment_id = ?").all(oldD.id) as { army_id: number }[];
        for (const { army_id } of linkedArmies) {
          const dup = database.prepare("SELECT 1 FROM army_detachments WHERE army_id = ? AND detachment_id = ?").get(army_id, newD.id);
          if (dup) database.prepare("DELETE FROM army_detachments WHERE army_id = ? AND detachment_id = ?").run(army_id, oldD.id);
          else database.prepare("UPDATE army_detachments SET detachment_id = ? WHERE army_id = ? AND detachment_id = ?").run(newD.id, army_id, oldD.id);
        }
      } else {
        database.prepare("DELETE FROM army_detachments WHERE detachment_id = ?").run(oldD.id);
      }
    }

    // enhancements/stratagems cascade-delete with their detachment;
    // detachments cascade-delete with the faction row itself.
    database.prepare("DELETE FROM factions WHERE id = ?").run(row.id);
  }

  // Armies whose faction name and faction_id disagree (seen: "Space Marines"
  // linked to Chaos Space Marines, so the builder showed Dark Pacts). Every
  // save path sets both together, so the name is the user's choice and the
  // link drifted; relink to the faction the name matches. The army routes now
  // derive the name from the id, so this can't recur.
  const factionByNorm = new Map(
    (database.prepare("SELECT id, name FROM factions").all() as { id: number; name: string }[]).map((f) => [
      normalizeFactionName(f.name),
      f,
    ])
  );
  const linkedArmies = database
    .prepare("SELECT a.id, a.faction, f.name AS linked_name FROM armies a JOIN factions f ON f.id = a.faction_id WHERE a.faction IS NOT NULL")
    .all() as { id: number; faction: string; linked_name: string }[];
  for (const a of linkedArmies) {
    if (normalizeFactionName(a.faction) === normalizeFactionName(a.linked_name)) continue;
    const match = factionByNorm.get(normalizeFactionName(a.faction));
    if (!match) continue;
    // Detachment and enhancement picks belong to the old faction's rules.
    database.prepare("UPDATE army_units SET detachment_id = NULL, enhancement_id = NULL WHERE army_id = ?").run(a.id);
    database.prepare("DELETE FROM army_detachments WHERE army_id = ?").run(a.id);
    database.prepare("UPDATE armies SET faction_id = ?, faction = ? WHERE id = ?").run(match.id, match.name, a.id);
  }

  // Which sub-faction (Chapter, Craftworld, …) a catalog datasheet is
  // exclusive to, e.g. "Dark Angels" — from Wahapedia's Source.csv via
  // fetchWahapediaCatalog(). NULL for a generic, faction-wide datasheet.
  const catalogCols = database.pragma("table_info(catalog_units)") as { name: string }[];
  if (!catalogCols.find((c) => c.name === "source")) {
    database.exec(`ALTER TABLE catalog_units ADD COLUMN source TEXT`);
  }
  // Fingerprint of the datasheet's content in Wahapedia's export (stats,
  // weapons, abilities, keywords, points) — see fetchWahapediaCatalog().
  if (!catalogCols.find((c) => c.name === "content_hash")) {
    database.exec(`ALTER TABLE catalog_units ADD COLUMN content_hash TEXT`);
  }

  // Matched play has no faction-wide stratagems — earlier syncs mis-filed
  // Boarding Actions cards under scope='faction'. Purge them; nothing writes
  // that scope any more.
  database.exec(`DELETE FROM stratagems WHERE scope = 'faction'`);

  // Migrate enhancements: the "<X> model/unit only." restriction, parsed out of
  // description — most enhancements are CHARACTER-bearer only, but some
  // detachments grant one to a specific non-CHARACTER unit instead.
  const enhCols = database.pragma("table_info(enhancements)") as { name: string }[];
  if (!enhCols.find((c) => c.name === "eligibility")) {
    database.exec(`ALTER TABLE enhancements ADD COLUMN eligibility TEXT`);
  }
  if (!enhCols.find((c) => c.name === "eligibility_scope")) {
    database.exec(`ALTER TABLE enhancements ADD COLUMN eligibility_scope TEXT`);
  }

  // Battle simulator — admin-only feature (see lib/battleSim.ts). One row per
  // auto-simulated battle plus its full turn-by-turn log.
  database.exec(`
    CREATE TABLE IF NOT EXISTS sim_battles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      army_a_id INTEGER NOT NULL REFERENCES armies(id) ON DELETE CASCADE,
      army_b_id INTEGER NOT NULL REFERENCES armies(id) ON DELETE CASCADE,
      mission_key TEXT NOT NULL,
      rounds INTEGER NOT NULL,
      winner TEXT NOT NULL CHECK(winner IN ('a','b','draw')),
      vp_a INTEGER NOT NULL DEFAULT 0,
      vp_b INTEGER NOT NULL DEFAULT 0,
      cp_a INTEGER NOT NULL DEFAULT 0,
      cp_b INTEGER NOT NULL DEFAULT 0,
      casualties_a INTEGER NOT NULL DEFAULT 0,
      casualties_b INTEGER NOT NULL DEFAULT 0,
      survivors_a INTEGER NOT NULL DEFAULT 0,
      survivors_b INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id),
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sim_battle_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      battle_id INTEGER NOT NULL REFERENCES sim_battles(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      round INTEGER NOT NULL,
      phase TEXT NOT NULL,
      message TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sim_battle_log_battle ON sim_battle_log(battle_id, seq);
  `);

  // Interactive (play phase-by-phase vs a computer opponent) battle simulator.
  // One row per battle; state_json/log_json are the full serialized engine
  // state (lib/battleSimLive.ts) and its running log, re-saved after every
  // decision — small enough (a handful of units per side) not to need a
  // separate log table like the batch simulator's.
  database.exec(`
    CREATE TABLE IF NOT EXISTS sim_live_battles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      player_army_id INTEGER NOT NULL REFERENCES armies(id) ON DELETE CASCADE,
      opponent_army_id INTEGER NOT NULL REFERENCES armies(id) ON DELETE CASCADE,
      mission_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'in_progress' CHECK(status IN ('in_progress','complete')),
      winner TEXT,
      state_json TEXT NOT NULL,
      log_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sim_live_battles_user ON sim_live_battles(user_id, status);
  `);

  // Spatial (real 2D board, real inches) battle simulator — same shape as
  // sim_live_battles, separate table because the state_json shape is
  // fundamentally different (positions, not zones) and mixing the two risks
  // one engine loading the other's rows.
  database.exec(`
    CREATE TABLE IF NOT EXISTS sim_spatial_battles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      player_army_id INTEGER NOT NULL REFERENCES armies(id) ON DELETE CASCADE,
      opponent_army_id INTEGER NOT NULL REFERENCES armies(id) ON DELETE CASCADE,
      mission_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'in_progress' CHECK(status IN ('in_progress','complete')),
      winner TEXT,
      state_json TEXT NOT NULL,
      log_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sim_spatial_battles_user ON sim_spatial_battles(user_id, status);
  `);

  // Tracks remaining uses of ONE SHOT weapons during a live match. Scoped to
  // (match_id, army_unit_id, weapon_name) rather than individual match_units
  // rows — weapon ownership is only known at the squad level (army_units.
  // selected_weapons is a count per weapon name, not tied to a specific
  // model), matching how the battle simulator treats ONE SHOT the same way
  // (lib/battleSim.ts's firedOneShot, lib/ruleKeywords.ts). Resets every
  // match for free since a new match never copies rows from an old one.
  database.exec(`
    CREATE TABLE IF NOT EXISTS match_weapon_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      army_unit_id INTEGER NOT NULL REFERENCES army_units(id) ON DELETE CASCADE,
      weapon_name TEXT NOT NULL,
      used_count INTEGER NOT NULL DEFAULT 0,
      UNIQUE(match_id, army_unit_id, weapon_name)
    );
    CREATE INDEX IF NOT EXISTS idx_match_weapon_usage_match ON match_weapon_usage(match_id);
  `);
}

export default getDb;
