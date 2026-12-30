export const EQUIPMENT_DOMAINS = [
  { id: 'tractor', label: '拖拉机' },
  { id: 'harvester', label: '收获机' },
  { id: 'implement', label: '农机具' },
]

const ids = EQUIPMENT_DOMAINS.map(({ id }) => id)

export function parseDomains(raw) {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return []
    }
  }
  return Array.isArray(raw) ? ids.filter((id) => raw.includes(id)) : []
}

export function sourceDomains(sourceId) {
  if (sourceId === 'OECD') return ['tractor']
  if (sourceId === 'EAEU') return ['tractor', 'implement']
  return [...ids]
}

const tractor =
  /\b(?:tractors?|traktor(?:s|en)?|tracteurs?|tractores|trator(?:es)?)\b|agricultural and forestry vehicles|трактор|拖拉机|\b65\.060\.10\b|\bHS\s*[:(]?\s*8701\b/i
const harvest =
  /\b(?:harvesters?|harvesting[- ](?:machinery|equipment)|threshers?|threshing|swathers?|windrowers?|(?:grain|corn)[- ]headers?|cotton pickers?|chaff cutters?|moissonneuses?|cosechadoras?)\b|mähdrescher|feldhäcksler|комбайн|уборочн|收获机|收割机|联合收获|采棉机|青贮机|脱粒机|\b65\.060\.50\b|\bHS\s*[:(]?\s*8433(?:\.5\d?|\s?5[19])\b/i
const implementTerm =
  /\b(?:agricultural implements?|seed(?:ing)? drills?|precision drills?|ploughs?|plows?|tillage|harrows?|subsoilers?|rotary tillers?|balers?|agricultural mowers?|mower[- ]conditioners?|tedders?|(?:fertili[sz]er|manure) spreaders?|slurry tankers?|front[- ]loaders?|interchangeable (?:towed|mounted) equipment|agricultural trailers?|transplanters?|mulchers?|weeders?|three[- ]point (?:hitch|linkage)|PTO drive shafts?|pulvérisateurs?|semoirs?|charrues?|presses? à balles|faucheuses?|feldspritzen?|pfl[uü]g(?:e)?|ballenpressen?)\b|sämaschine|农机具|机具|喷雾机|植保机|播种机|插秧机|旋耕机|打捆机|割草机|施肥机|挂车|\b65\.060\.(?:20|30|40)\b|\bHS\s*[:(]?\s*(?:8432(?:[.\s]?\d\d)?|8424[.\s]?82|8433[.\s]?(?:20|30|40))\b/i
const machinery =
  /\bagricultur\w*|\bfarm(?:s|ing|ers?)?\b|\bmachinery\b|\b(?:tractor|harvester)s?\b|\b(?:ISOBUS|Kuhn|Amazone|Horsch|Kverneland|P[öo]ttinger|V[äa]derstad|Hardi|Berthoud|Hagie|John Deere|Case IH|New Holland)\b|农机|田间|農業/i
const fieldWork = /\b(?:crops?|orchards?|vineyards?|seedbeds?|nozzles?|row[- ]units?|seed metering)\b/i
const farmAttachment =
  /\b(?:agricultural spreaders?|(?:farm|hay|forage|rotary) rakes?|(?:mechanical|row[- ]crop) hoes?|(?:boom|air[- ]assisted|field|orchard|vineyard)[- ]sprayers?|(?:precision|row[- ]crop|seed)[- ]planters?|(?:no[- ]till|direct)[- ](?:drills?|seeders?))\b/i
const implementNoun = /\b(?:new|mounted|towed|compatible|tractor|farm|farming|tillage|planting|powered)\s+implements?\b|\bimplements (?:for|such as|include)\b/i
const combineNoun = /\b(?:(?:self[- ]propelled|rotary|axial[- ]flow|rice|wheat|grain|forage|cereal) combines?|combine headers?|combine harvesters?|combine (?:maintenance|capacity|settings|threshing))\b/i
const noise =
  /\b(?:tractor zoom|semi[- ]tractors?|semi[- ]trailers?|tractor[- ]trailers?|truck tractors?|(?:lawn(?: and garden)?|garden)[- ]tractors?|(?:lawn(?: and garden)?|garden|robotic lawn)[- ](?:mowers?|sprayers?|trimmers?|rakes?|hoes?)|(?:lawn|snow)[- ]plows?|(?:industrial[- ]|automotive[- ]|electrostatic[- ]|(?:industrial |automotive )?paint[- ]|coating[- ])sprayers?|(?:energy|data|web|email) harvesters?|(?:waste|recycling|cardboard) balers?|(?:torrent|BitTorrent)[- ]seeders?|(?:round|square|flower|garden|decorative|plastic)[- ]planters?|(?:factory|warehouse|construction|forklift|wheel|skid[- ]steer)[- ](?:front[- ])?loaders?|sprayers? for (?:paint|coating))\b|草坪(?:割草机|拖拉机)|园艺割草机/gi
const generalIsoTitle =
  /\bagricultural (?:machinery|equipment)\b|\bforestry machinery\b|农业机械|农林机械/i

function keywords(text) {
  const result = []
  const clean = text
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(noise, ' ')
    .replace(/\bHS\b([^\n]*)/gi, (_, codes) => 'HS' + codes.replace(/([,;]\s*)(?=\d{4}\b)/g, '$1HS '))
  const explicitAgriculture = generalIsoTitle.test(clean)
  for (const scope of clean.split(/\n+|[.!?]\s+/)) {
    const farm = machinery.test(scope)
    const field = farm || explicitAgriculture || fieldWork.test(scope)
    if (tractor.test(scope)) result.push('tractor')
    if (
      harvest.test(scope) || combineNoun.test(scope) ||
      (field && /\b(?:reapers?|combines)\b/i.test(scope)) ||
      (farm && /\bcombine\b/i.test(scope) && /\b(?:grain tanks?|threshing|cutting widths?|rotors?)\b/i.test(scope))
    )
      result.push('harvester')
    if (
      implementTerm.test(scope) || farmAttachment.test(scope) ||
      (field && /\b(?:sprayers?|seeders?|planters?|cultivators?|crop protection)\b/i.test(scope)) ||
      (farm && /\b(?:mowers?|spreaders?)\b/i.test(scope)) ||
      (farm && /\b(?:rakes?|hoes?)\b/i.test(scope) &&
        /\b(?:hay|forage|rotary|windrow|tedder|tines?|mounted|towed|three[- ]point|mechanical|row crop)\b/i.test(scope)) ||
      (farm && implementNoun.test(scope))
    )
      result.push('implement')
  }
  return result
}

const tractorRoots = /\b(?:[03]?(?:2013R0167|2014R1322|2015R0068|2015R0208|2015R0504|2018R0985)|167\s*\/\s*2013|2014\/1322|2015\/(?:68|208|504)|2018\/985)\b/i
const towedRoots = /\b(?:[03]?(?:2013R0167|2015R0068|2015R0208)|167\s*\/\s*2013|2015\/(?:68|208))\b/i
const machineryRoot = /\b(?:[03]?2023R1230|2023\/1230)\b/i
const nrmmRoots = /\b(?:[03]?(?:2025R0014|2016R1628)|2025\/14|2016\/1628)\b/i

export function classifyEquipment({ source, ref, title, bases, file, body, tags }) {
  if (source === 'OECD') return ['tractor']
  let tagList = tags
  if (typeof tags === 'string') {
    try {
      tagList = JSON.parse(tags)
    } catch {
      // A caller may supply plain tags as well as the stored JSON array.
    }
  }
  if (!Array.isArray(tagList) && typeof tagList !== 'string') tagList = []
  const text = [title, bases, tagList, body].flat().join('\n')
  if (source === 'EAEU' && /\b031\s*\/\s*2012\b/.test(ref + ' ' + text))
    return ['tractor', 'implement']

  const result = [...parseDomains(tagList), ...keywords(text)]
  if (source === 'EU') {
    const celex = [bases, ref].join(' ')
    if (tractorRoots.test(celex)) {
      result.push('tractor')
      if (towedRoots.test(celex) || /\b(?:towed|interchangeable|trailers?|categor(?:y|ies)\s+[SR]\d*)\b/i.test(text))
        result.push('implement')
    }
    if (machineryRoot.test(celex) || nrmmRoots.test(celex)) result.push('harvester', 'implement')
    if (nrmmRoots.test(celex) && /\b(?:167\s*\/\s*2013|[03]?2013R0167)\b/i.test(text))
      result.push('tractor')
  }
  if (source === 'ISO') {
    const catalogue = [file, bases, title, body].join(' ')
    if (/\b(?:65\.060\.10|47032|SC\s*4)\b/i.test(catalogue)) result.push('tractor')
    if (/\b65\.060\.50\b/.test(catalogue)) result.push('harvester')
    if (/\b65\.060\.(?:20|30|40)\b/.test(catalogue)) result.push('implement')
    if (!result.length && /\b(?:65\.060\.01|47012|47022)\b/.test(catalogue) && generalIsoTitle.test(title))
      result.push(...ids)
  }
  if (source === 'SC19') {
    result.push('tractor', 'implement')
    if (/\bharvest\w*|\bagricultural machinery\b|\bself[- ]propelled\b|\bautonomous\b|\b(?:18497|11783)\b|收获/i.test(title))
      result.push('harvester')
  }
  return parseDomains(result)
}
