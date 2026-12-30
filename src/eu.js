const machineryRoots = [
  '32023R1230',
  '32025R0014',
  '32016R1628',
]
export const roots = [
  '32013R0167',
  '32014R1322',
  '32015R0068',
  '32015R0208',
  '32015R0504',
  '32018R0985',
  ...machineryRoots,
]
export function euQuery(ids = roots, exact = false) {
  if (!ids.every((id) => /^3\d{4}[RLD]\d{4}$/.test(id))) throw Error('CELEX 编号无效')
  const celexValues = (list) => list.map((id) => '"' + id + '"^^xsd:string').join(' ')
  const values = celexValues(ids)
  const baseActs = celexValues(ids.filter((id) => machineryRoots.includes(id)))
  const relation = exact
    ? `VALUES ?id { ${values} }`
    : `VALUES ?base { ${values} }
 {
   ?root cdm:resource_legal_id_celex ?base .
   VALUES ?rel { cdm:resource_legal_amends_resource_legal cdm:resource_legal_corrects_resource_legal cdm:resource_legal_proposes_to_amend_resource_legal cdm:act_consolidated_consolidates_resource_legal cdm:resource_legal_completes_resource_legal cdm:resource_legal_repeals_resource_legal }
   ?act ?rel ?root .
 }
 ${baseActs ? `UNION { VALUES ?base { ${baseActs} } ?act cdm:resource_legal_id_celex ?base . }` : ''}`
  const q = `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT DISTINCT ${exact ? '' : '?base ?rel '}?id ?date ?title ?item ?format WHERE {
 ${relation}
 ?act cdm:resource_legal_id_celex ?id ; cdm:work_date_document ?date .
 ?e cdm:expression_belongs_to_work ?act ; cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ; cdm:expression_title ?title .
 OPTIONAL { ?item cdm:manifestation_manifests_expression ?e ; cdm:manifestation_type ?format .
 FILTER(str(?format) IN ("pdf","pdfa1a","pdfa2a","xhtml","html")) }
} ORDER BY DESC(?date) LIMIT 1500`
  return 'https://publications.europa.eu/webapi/rdf/sparql?query=' + encodeURIComponent(q) + '&format=json'
}

export function cellarFile(row) {
  const uri = row.item?.value
  if (!/^https?:\/\/publications\.europa\.eu\/resource\/cellar\/[0-9a-f.-]+$/i.test(uri)) return
  const ext = row.format.value.includes('html') ? 'html' : 'pdf'
  return { ext, file: uri.replace('http:', 'https:') + '/DOC_1' }
}
