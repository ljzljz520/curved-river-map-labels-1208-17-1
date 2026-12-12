/**
 * Names used by the generated acceptance corpus. Kept as TS so both the
 * build-time font asset generator and the fixture generator agree on the
 * glyph inventory.
 */
export const RIVER_NAMES = [
  '清溪河',
  '白沙溪',
  '青石河',
  '月牙湾',
  '落雁溪',
  '云岭河',
  '柳叶溪',
  '回龙河',
  '望江溪',
  '碧潭河',
  '双溪',
  '荷花塘',
  '石桥河',
  '黄泥湾',
  '南浦溪',
  '北涧河',
  '松风溪',
  '桃花溪',
  '芦花河',
  '雁荡溪',
  '金鸡岭溪',
  '白马河',
  '青龙溪',
  '凤凰溪',
  '玉带河',
  '珍珠溪',
  '紫云河',
  '锦江溪',
  '翠微河',
  '烟雨溪',
  '枫林河',
  '竹溪',
  '梅溪',
  '兰溪',
  '桂溪',
  '梧桐溪',
  '石榴河',
  '杨柳溪',
  '杏花河',
  '菱湖溪',
] as const;

export const TRIBUTARY_NAMES = [
  '东溪',
  '西溪',
  '南溪',
  '北溪',
  '双溪',
  '小河口',
  '大河口',
] as const;

export const CONFLUENCE_NAME = '清溪河';
export const CONFLUENCE_ALIAS = '清溪河故道';

export const NAME_CORPUS: string[] = [
  ...RIVER_NAMES,
  ...TRIBUTARY_NAMES,
  ...CONFLUENCE_ALIAS,
];
