/**
 * Texture paths. A path like "block/stone" means assets/minecraft/textures/block/stone.png;
 * "mymod:item/gem" means assets/mymod/textures/item/gem.png. The list below is for suggestions only:
 * any valid path can be typed, and importing a pack or the game's .jar lists exactly what it has.
 */
export const PATH_RE = /^(?:[a-z0-9_.-]+:)?[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/;

export function validPath(p: string) {
  return PATH_RE.test(p) && !p.split(/[/:]/).some((s) => s === '.' || s === '..') && p.length <= 200;
}

/** One drawing can replace several textures: its paths are separated by spaces. */
export const splitPaths = (value: string) => [...new Set(value.split(/\s+/).filter(Boolean))];
export const validPaths = (value: string) => splitPaths(value).every(validPath);

/** The elytra has the same layout as a cape file. Its texture moved in 1.21.2. */
export const ELYTRA_PATH = 'entity/equipment/wings/elytra';
const OLD_ELYTRA_PATH = 'entity/elytra', ELYTRA_MOVED = 42;
/**
 * The game takes capes from the player's account, never from a resource pack. The CapeChanger mod reads one from
 * assets/capechanger/cape.png, which is outside the usual textures folder.
 */
export const CAPE_PATH = 'capechanger:cape';
const CAPE_FILE = 'assets/capechanger/cape.png';
export const isElytraPath = (path: string) => path === ELYTRA_PATH || path === OLD_ELYTRA_PATH;

/** A path as the given pack format expects it, so one setting works for every version. */
export const pathForFormat = (path: string, major: number) => (isElytraPath(path) ? (major >= ELYTRA_MOVED ? ELYTRA_PATH : OLD_ELYTRA_PATH) : path);

export function textureFile(path: string) {
  if (path === CAPE_PATH) return CAPE_FILE;
  const i = path.indexOf(':');
  const ns = i < 0 ? 'minecraft' : path.slice(0, i);
  return `assets/${ns}/textures/${i < 0 ? path : path.slice(i + 1)}.png`;
}

/** assets/<ns>/textures/<path>.png -> texture path, or null. */
export function pathFromFile(file: string): string | null {
  if (file === CAPE_FILE) return CAPE_PATH;
  const m = file.match(/^assets\/([a-z0-9_.-]+)\/textures\/(.+)\.png$/);
  if (!m) return null;
  return m[1] === 'minecraft' ? m[2] : `${m[1]}:${m[2]}`;
}

const blocks = `stone granite polished_granite diorite polished_diorite andesite polished_andesite deepslate cobbled_deepslate
dirt coarse_dirt rooted_dirt grass_block_top grass_block_side grass_block_side_overlay grass_block_snow podzol_top podzol_side mycelium_top mycelium_side
cobblestone mossy_cobblestone bedrock sand red_sand gravel clay snow ice packed_ice blue_ice obsidian crying_obsidian netherrack soul_sand soul_soil
glowstone end_stone sandstone sandstone_top sandstone_bottom red_sandstone bricks stone_bricks mossy_stone_bricks cracked_stone_bricks chiseled_stone_bricks
oak_planks spruce_planks birch_planks jungle_planks acacia_planks dark_oak_planks mangrove_planks cherry_planks bamboo_planks crimson_planks warped_planks
oak_log oak_log_top spruce_log spruce_log_top birch_log birch_log_top jungle_log jungle_log_top acacia_log acacia_log_top dark_oak_log dark_oak_log_top cherry_log cherry_log_top
oak_leaves spruce_leaves birch_leaves jungle_leaves acacia_leaves dark_oak_leaves azalea_leaves cherry_leaves
glass white_wool orange_wool magenta_wool light_blue_wool yellow_wool lime_wool pink_wool gray_wool light_gray_wool cyan_wool purple_wool blue_wool brown_wool green_wool red_wool black_wool
white_concrete red_concrete blue_concrete black_concrete terracotta white_terracotta
coal_ore iron_ore copper_ore gold_ore redstone_ore lapis_ore diamond_ore emerald_ore deepslate_diamond_ore nether_quartz_ore ancient_debris_side
coal_block iron_block copper_block gold_block redstone_block lapis_block diamond_block emerald_block netherite_block quartz_block_side amethyst_block
crafting_table_top crafting_table_front crafting_table_side furnace_front furnace_front_on furnace_side furnace_top chest_top
bookshelf tnt_side tnt_top tnt_bottom pumpkin_side pumpkin_top carved_pumpkin jack_o_lantern melon_side melon_top hay_block_side hay_block_top
water_still water_flow lava_still lava_flow fire_0 fire_1 nether_portal sea_lantern prismarine dark_prismarine prismarine_bricks magma
torch lantern redstone_torch rail ladder oak_door_top oak_door_bottom oak_trapdoor iron_bars
short_grass tall_grass_top tall_grass_bottom fern dandelion poppy blue_orchid allium azure_bluet oxeye_daisy cornflower lily_of_the_valley sunflower_front
sugar_cane cactus_side cactus_top kelp vine wheat_stage7 destroy_stage_0 destroy_stage_9`;

const items = `diamond emerald iron_ingot gold_ingot copper_ingot netherite_ingot coal charcoal redstone lapis_lazuli quartz amethyst_shard stick string feather flint leather bone
wooden_sword stone_sword iron_sword golden_sword diamond_sword netherite_sword wooden_pickaxe stone_pickaxe iron_pickaxe golden_pickaxe diamond_pickaxe netherite_pickaxe
iron_axe diamond_axe iron_shovel diamond_shovel iron_hoe diamond_hoe bow crossbow_standby arrow trident shield fishing_rod flint_and_steel shears
apple golden_apple bread carrot potato baked_potato beef cooked_beef porkchop cooked_porkchop chicken cooked_chicken cod salmon cookie cake melon_slice sweet_berries
iron_helmet iron_chestplate iron_leggings iron_boots diamond_helmet diamond_chestplate diamond_leggings diamond_boots elytra totem_of_undying
ender_pearl ender_eye blaze_rod slime_ball egg snowball book writable_book enchanted_book paper map compass_00 clock_00 bucket water_bucket lava_bucket milk_bucket
potion experience_bottle glass_bottle music_disc_cat name_tag saddle lead oak_boat minecart`;

export const COMMON_PATHS: string[] = [
  ...blocks.split(/\s+/).filter(Boolean).map((n) => `block/${n}`),
  ...items.split(/\s+/).filter(Boolean).map((n) => `item/${n}`),
  'entity/player/wide/steve', 'entity/player/slim/alex', ELYTRA_PATH, CAPE_PATH, 'entity/creeper/creeper', 'entity/zombie/zombie', 'entity/skeleton/skeleton',
  'entity/chest/normal', 'entity/sign/oak', 'painting/kebab', 'painting/aztec', 'painting/back',
  'particle/flame', 'particle/heart', 'particle/note', 'gui/widgets', 'gui/icons', 'misc/pumpkinblur', 'environment/sun', 'environment/moon_phases',
];
