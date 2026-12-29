export const roots = ['32013R0167', '32014R1322', '32015R0068', '32015R0208', '32015R0504', '32018R0985']
export function euQuery(ids = roots) {
  const values = ids.map((id) => '"' + id + '"^^xsd:string').join(' ')
  const q = `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT DISTINCT ?base ?rel ?id ?date ?title ?item ?format WHERE {
 VALUES ?base { ${values} }
 ?root cdm:resource_legal_id_celex ?base .
 VALUES ?rel { cdm:resource_legal_amends_resource_legal cdm:resource_legal_corrects_resource_legal cdm:resource_legal_proposes_to_amend_resource_legal cdm:act_consolidated_consolidates_resource_legal cdm:resource_legal_completes_resource_legal cdm:resource_legal_repeals_resource_legal }
 ?act ?rel ?root ; cdm:resource_legal_id_celex ?id ; cdm:work_date_document ?date .
 ?e cdm:expression_belongs_to_work ?act ; cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ; cdm:expression_title ?title .
 OPTIONAL { ?item cdm:manifestation_manifests_expression ?e ; cdm:manifestation_type ?format .
 FILTER(str(?format) IN ("pdf","pdfa1a","pdfa2a","xhtml","html")) }
} ORDER BY DESC(?date) LIMIT 1500`
  return (
    'https://publications.europa.eu/webapi/rdf/sparql?query=' + encodeURIComponent(q) + '&format=json'
  )
}
