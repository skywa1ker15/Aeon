/** Words no generated language should produce: slurs, obscenities, and well-known real names. */
const RUDE = /fuck|fuk|shit|cunt|kunt|cock|kok$|dick|dik$|piss|nig|neg[er]|fag|rape|slut|whor|wank|tits|anus|anal|penis|vagin|puta|puto|pute|merd|kaka|caca|culo|kulo|kike|chink|gook|spic|spik|paki|coon|kun$|jap$|arse|^ass|bitch|bich|nazi|hitl|poop|^p[eoi]+$|sex|seks|porn|^cum|^kum$|semen|kurva|kurwa|suka|pizda|^hui$|^huy|chut|lund|rand[iy]|gand|kontol|memek|babi$|dago|kaf+ir|kafi|homo|twat|prick|tard$|jihad|isis|satan|^kkk/
const REAL = new Set(('africa asia europa europe america india china iran iraq israel syria egypt libya sudan niger nigeria mali chad kenya ghana gambia angola uganda rwanda malawi namibia tunisia algeria togo benin gabon '
  + 'cuba haiti peru chile bolivia brazil mexico panama canada nepal bhutan burma laos japan korea taiwan java sumatra bali timor papua samoa tonga fiji hawaii tahiti maori oman qatar kuwait jordan yemen turkey '
  + 'russia ukraine poland latvia estonia malta monaco italia italy espana roma rome paris london berlin madrid lima quito kiev kyiv oslo delhi mumbai osaka kyoto tokyo seoul hanoi manila jakarta cairo tunis tripoli '
  + 'accra lagos nairobi kigali harare lusaka luanda dakar rabat tehran kabul lahore dhaka karachi sana doha dubai mecca medina gaza haifa ankara sofia minsk riga vienna milano torino genoa napoli siena venice '
  + 'texas ohio utah iowa idaho nevada alaska arizona miami dakota omaha kansas toronto sinai sahara nile niles indus ganga ganges volga amazon congo zambezi mekong yangtze atlas andes alps etna fuji everest '
  + 'maria mary anna ana hanna sara sarah lisa laura nina mona lena elena tina rita rosa eva emma ella nora sofia julia tara maya kate john juan ivan peter pedro paul pablo marco mark luke lucas david daniel adam noah '
  + 'ali omar hassan ahmed mohamed muhammad jesus christ buddha krishna shiva vishnu rama allah yahweh zeus odin thor loki isis osiris stalin lenin mao putin obama trump biden gandhi mandela napoleon caesar '
  + 'sauron gandalf frodo mordor tesla toyota honda nokia sony ikea lego pepsi cola nike lada kia mazda').split(' '))

const PLAIN: Readonly<Record<string, string>> = { ā: 'a', ē: 'e', ī: 'i', ō: 'o', ū: 'u', ö: 'o', ü: 'u', ë: 'e', "'": '' }
const fold = (word: string): string => word.toLowerCase().replace(/[āēīōūöüë']/g, (c) => PLAIN[c]!)

export const isUnfit = (word: string): boolean => RUDE.test(fold(word))
/** Stricter test for names shown on maps and in histories. */
export const isUnfitName = (name: string): boolean => {
  const f = fold(name)
  return RUDE.test(f) || REAL.has(f)
}
