import type { Pool } from 'pg';
import { OPENING_BALANCE, VOLUME } from './config.ts';

const TOTAL_PLAYERS = VOLUME.players + VOLUME.fillerPlayers;

const PLAYERS = [
  `create temp table stress_player as
     select n, gen_random_uuid() as user_id, gen_random_uuid() as wallet_id,
            now() - (random() * interval '365 days') as created_at
     from generate_series(1, ${TOTAL_PLAYERS}) n`,
  `create index on stress_player (n)`,
  `insert into "user" (id, name, email, email_verified, username, language, created_at, updated_at)
     select user_id, 'Stress ' || n, 'stress.' || n || '@stress.example', true, 'stress' || n, 'en',
            created_at, created_at
     from stress_player`,
  `insert into player (user_id, country, currency, status, kyc_status, date_of_birth, terms_version,
                       terms_accepted_at, age_accepted_at, last_seen_at, created_at, updated_at)
     select user_id, 'PL', 'USD', 'active', 'approved', date '1990-01-01', 'stress-v1',
            created_at, created_at, now() - random() * interval '30 days', created_at, created_at
     from stress_player`,
  `insert into wallet (id, user_id, currency, updated_at)
     select wallet_id, user_id, 'USD', created_at from stress_player`,
  `insert into wallet_balance (wallet_id, currency, amount)
     select wallet_id, 'USD', ${OPENING_BALANCE} from stress_player`,
  `insert into wallet_transaction (wallet_id, type, amount, currency, status, direction,
                                   balance_after, provider_name, provider_ref_id, created_at)
     select wallet_id, 'deposit', ${OPENING_BALANCE}, 'USD', 'completed', 'credit',
            ${OPENING_BALANCE}, 'stress', 'opening:' || n, created_at
     from stress_player`,
];

const CREDENTIALS = `insert into account (account_id, provider_id, user_id, password, updated_at)
  select user_id::text, 'credential', user_id, $1, now() from stress_player where n <= $2`;

const LIMITS = `insert into user_limit (user_id, type, period, amount, currency, updated_at)
  select user_id, type, period, 100000000, 'USD', now()
  from stress_player
  cross join (values ('wager', 'daily'), ('loss', 'monthly')) as limits(type, period)
  where n <= ${VOLUME.players} and n % 3 = 0`;

const CATALOG = [
  `insert into game_provider (slug, name, is_active, updated_at)
     select 'stress-provider-' || n, 'Stress Provider ' || n, true, now()
     from generate_series(1, 40) n`,
  `insert into game (name, slug, provider_id, aggregator, is_active, review_status, game_type,
                     wager_product, thumbnail_url)
     select 'Stress Game ' || n, 'stress-game-' || n, p.id, 'direct', true, 'approved', 'casino',
            'casino', 'https://cdn.stress.example/' || n || '.webp'
     from generate_series(1, ${VOLUME.games}) n
     join game_provider p on p.slug = 'stress-provider-' || (1 + n % 40)`,
  `insert into game_category_game (game_id, category_id, position)
     select g.id, c.id, row_number() over (partition by c.id order by g.slug)
     from (select id, slug, row_number() over (order by slug) as n from game
           where slug like 'stress-game-%') g
     join (select id, row_number() over (order by slug) as n, count(*) over () as total
           from game_category) c on c.n = 1 + g.n % c.total`,
  `insert into lobby_category (name, slug, sort_order) values ('Stress lobby', 'stress-lobby', 99)`,
  `insert into lobby_category_game (category_id, game_id, sort_order)
     select c.id, g.id, row_number() over (order by g.slug)
     from lobby_category c cross join game g
     where c.slug = 'stress-lobby' and g.slug like 'stress-game-%'`,
];

const HISTORY = [
  `create temp table stress_game as
     select id, row_number() over (order by slug) as n from game where slug like 'stress-game-%'`,
  `create index on stress_game (n)`,
  `create temp table stress_round as
     select gen_random_uuid() as id, g.id as game_id, p.user_id, p.wallet_id, r.stake, r.played_at
     from (select n, (1 + floor(random() * 20))::numeric as stake,
                  now() - (random() ^ 2 * interval '90 days') - interval '1 minute' as played_at,
                  case when n % 2 = 0 then 1 + n / 2 % ${VOLUME.players}
                       else 1 + n % ${TOTAL_PLAYERS} end as player_n
           from generate_series(1, ${VOLUME.rounds}) n) r
     join stress_player p on p.n = r.player_n
     join stress_game g on g.n = 1 + r.n % ${VOLUME.games}
     order by r.played_at`,
  `insert into game_round (id, game_id, user_id, status, bet_amount, win_amount, currency,
                           started_at, ended_at, wager_product)
     select id, game_id, user_id, 'completed', stake, stake, 'USD', played_at,
            played_at + interval '5 seconds', 'casino'
     from stress_round`,
  `insert into wallet_transaction (wallet_id, type, amount, currency, status, direction,
                                   balance_after, provider_name, provider_ref_id,
                                   external_round_id, wager_product, created_at)
     select wallet_id, leg.type::wallet_transaction_type, stake, 'USD', 'completed',
            leg.direction::wallet_transaction_direction, ${OPENING_BALANCE} - leg.owed * stake,
            'internal', leg.type || ':' || id, id::text, 'casino', played_at + leg.owed_at
     from stress_round
     cross join (values ('bet', 'debit', 1, interval '0'), ('win', 'credit', 0, interval '5 seconds'))
       as leg(type, direction, owed, owed_at)`,
  `insert into event_outbox (event_id, topic, payload, occurred_at, published_at, created_at)
     select gen_random_uuid()::text, 'wallet.balance.changed',
            jsonb_build_object('userId', gen_random_uuid(), 'amount', '10', 'currency', 'USD',
                               'transactionId', gen_random_uuid(), 'type', 'bet',
                               'direction', 'debit'),
            at, at + interval '200 milliseconds', at
     from (select now() - n * interval '1 second' as at
           from generate_series(1, ${VOLUME.outboxRows}) n) as emitted`,
  `insert into notification (user_id, type, title, body, created_at, read_at)
     select p.user_id, 'stress.notice', 'Notice ' || notice, 'Body ' || notice,
            now() - random() * interval '60 days', case when notice % 4 = 0 then null else now() end
     from generate_series(1, ${VOLUME.notifications}) notice
     join stress_player p on p.n = 1 + notice % ${VOLUME.players}`,
  `insert into promo_race (name, currency, start_at, end_at, prize_pool, positions,
                           eligible_products)
     select 'Stress race ' || n, 'USD', now() - interval '1 day', now() + interval '30 days', 1000,
            '[{"position": 1, "prize": "1000"}]'::jsonb, array['casino']
     from generate_series(1, 2) n`,
];

export async function insertVolume(pool: Pool, passwordHash: string): Promise<void> {
  const client = await pool.connect();
  try {
    for (const statement of [...PLAYERS, LIMITS, ...CATALOG, ...HISTORY]) {
      await client.query(statement);
    }
    await client.query(CREDENTIALS, [passwordHash, VOLUME.players]);
  } finally {
    client.release();
  }
}
