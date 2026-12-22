import type { ChatRoomCategory } from '@openora/core/engagement/contracts/chat';

export const FIRST_NAMES = [
  'Alex',
  'Maria',
  'Liam',
  'Sofia',
  'Noah',
  'Emma',
  'Lucas',
  'Olivia',
  'Mateo',
  'Ava',
  'Hugo',
  'Mia',
  'Leon',
  'Elena',
  'Adam',
  'Chloe',
  'Jonas',
  'Nora',
  'Daniel',
  'Lea',
  'Ivan',
  'Sara',
  'Felix',
  'Anna',
  'Oscar',
  'Lina',
  'Theo',
  'Zoe',
  'Max',
  'Iris',
] as const;

export const LAST_NAMES = [
  'Novak',
  'Kowalski',
  'Muller',
  'Rossi',
  'Garcia',
  'Andersen',
  'Silva',
  'Dubois',
  'Horvath',
  'Petrov',
  'Nilsson',
  'Fischer',
  'Costa',
  'Larsen',
  'Weber',
  'Romano',
  'Schmidt',
  'Lopez',
  'Jensen',
  'Moreau',
] as const;

export const LOCALES = [
  ['DE', 'EUR', 'de'],
  ['GB', 'GBP', 'en'],
  ['CA', 'CAD', 'en'],
  ['SE', 'SEK', 'sv'],
  ['ES', 'EUR', 'es'],
  ['FR', 'EUR', 'fr'],
  ['NO', 'NOK', 'no'],
  ['IT', 'EUR', 'it'],
] as const;

export const STATUS_WEIGHTS = [
  ['active', 60],
  ['dormant', 16],
  ['self_excluded', 9],
  ['suspended', 9],
  ['closed', 6],
] as const;

export const KYC_WEIGHTS = [
  ['approved', 62],
  ['pending', 26],
  ['rejected', 12],
] as const;

export const PHONE_NUMBERS = [
  '+4915201234567',
  '+4407911123456',
  '+14165550101',
  '+46701234567',
  '+34612345678',
  '+33612345678',
  '+4791234567',
  '+393331234567',
  '+4915207654321',
  '+4407911654321',
  '+14165550202',
  '+46709876543',
  '+34698765432',
  '+33698765432',
  '+4798765432',
  '+393339876543',
  '+4915209988776',
  '+4407922334455',
  '+14165550303',
  '+46731122334',
  '+34611223344',
  '+33611223344',
  '+4792233445',
  '+393312233445',
  '+4915203344556',
  '+4407933445566',
  '+14165550404',
  '+46744556677',
  '+34633445566',
  '+33644556677',
  '+4793344556',
  '+393323344556',
  '+4915204455667',
  '+4407944556677',
  '+14165550505',
  '+46755667788',
] as const;

export const DEMO_AGGREGATOR = 'everymatrix';

export const GAMES = [
  ['Gates of Olympus', 'Pragmatic Play', 'slots'],
  ['Sweet Bonanza', 'Pragmatic Play', 'slots'],
  ['Book of Dead', "Play'n GO", 'slots'],
  ['Starburst', 'NetEnt', 'slots'],
  ["Gonzo's Quest", 'NetEnt', 'slots'],
  ['Wanted Dead or a Wild', 'Hacksaw Gaming', 'slots'],
  ['Le Bandit', 'Hacksaw Gaming', 'slots'],
  ['Lightning Roulette', 'Evolution', 'live'],
  ['Crazy Time', 'Evolution', 'live'],
  ['Blackjack VIP', 'Evolution', 'live'],
  ['Mega Ball', 'Evolution', 'live'],
  ['European Roulette', 'NetEnt', 'table'],
  ['Aviator', 'Spribe', 'crash'],
  ['Plinko', 'Spribe', 'crash'],
] as const;

type ChatRoomSeed = {
  slug: string;
  name: string;
  category: ChatRoomCategory | null;
  isPublic?: boolean;
  joinCode?: string;
  messages: readonly string[];
};

export const CHAT_ROOMS: readonly ChatRoomSeed[] = [
  {
    slug: '__global',
    name: 'Global',
    category: null,
    messages: [],
  },
  {
    slug: 'sports',
    name: 'Sports',
    category: 'games-sports',
    messages: [
      'Big match tonight - who are you backing?',
      'Odds are looking great on the underdog.',
      'Anyone else watching the derby this weekend?',
      'That live-betting swing was wild.',
    ],
  },
  {
    slug: 'wheel-spin',
    name: 'Wheel Spin',
    category: 'games-sports',
    messages: [
      'Share your wins here!',
      'Jackpot season has begun!',
      'So close to the wheel bonus, ugh 😅',
      'Congrats on the big spin!',
    ],
  },
  {
    slug: 'latam',
    name: 'LATAM',
    category: 'regions',
    messages: [],
  },
  {
    slug: 'europe',
    name: 'Europe',
    category: 'regions',
    messages: [],
  },
  {
    slug: 'asia',
    name: 'Asia',
    category: 'regions',
    messages: [],
  },
  {
    slug: 'africa',
    name: 'Africa',
    category: 'regions',
    messages: [],
  },
  {
    slug: 'english',
    name: 'English',
    category: 'languages',
    messages: [],
  },
  {
    slug: 'india',
    name: 'India',
    category: 'languages',
    messages: [],
  },
  {
    slug: 'chinese',
    name: 'Chinese',
    category: 'languages',
    messages: [],
  },
  {
    slug: 'spanish',
    name: 'Spanish',
    category: 'languages',
    messages: [],
  },
  {
    slug: 'russian',
    name: 'Russian',
    category: 'languages',
    messages: [],
  },
  {
    slug: 'french',
    name: 'French',
    category: 'languages',
    messages: [],
  },
  {
    slug: 'arabic',
    name: 'Arabic',
    category: 'languages',
    messages: [],
  },
  {
    slug: 'bengali',
    name: 'Bengali',
    category: 'languages',
    messages: [],
  },
  {
    slug: 'portuguese',
    name: 'Portuguese',
    category: 'languages',
    messages: [],
  },
  {
    slug: 'high-rollers-club',
    name: 'High Rollers Club',
    category: 'private-channels',
    isPublic: false,
    joinCode: 'HR7C2P',
    messages: [],
  },
  {
    slug: 'squad-lobby',
    name: 'Squad Lobby',
    category: 'private-channels',
    isPublic: false,
    joinCode: 'SQ8D4M',
    messages: [],
  },
  {
    slug: 'vip-whales',
    name: 'VIP Whales',
    category: 'private-channels',
    isPublic: false,
    joinCode: 'VW9H3K',
    messages: [],
  },
];

export const CHAT_RULES = [
  "Don't spam & don't use excessive capital letters when chatting.",
  "Don't harass or be offensive to other users or staff.",
  "Don't share any personal information (including socials) of you or other players.",
  "Don't beg or ask for loans, rains or tips.",
  "Don't use alternative (alts) accounts on chat, that is strictly forbidden.",
  'No suspicious behavior that can be seen as potential scams.',
  "Don't engage in any forms of advertising/trading/selling/buying or offering services.",
  'No discussion of streamers or Twitch or any other similar platforms.',
  "Don't use URL shortening services. Always submit the full link.",
  "Don't share codes, scripts or any other bot service.",
  'Only use the language specified in the chat channel, potential abuse will be sanctioned.',
  'No politics & no religion talk in chat, this one is strictly forbidden.',
] as const;

export const GLOBAL_CHAT = [
  'Good luck everyone! 🍀',
  'Anyone on the new slots tonight?',
  'Big win on Aviator just now 🚀',
  'gl hf all',
  'Tried Sweet Bonanza today, pretty fun',
  'That Book of Dead session was rough 😅',
  'Lightning Roulette hitting hard tonight ⚡',
  'Remember to set your limits, stay safe out there',
  'Who is up for a Gates of Olympus run?',
  'Cashed out just in time, phew',
] as const;
