"""Versioned template license language stored with each new grant."""

LICENSE_TERMS_VERSION = 1
LICENSE_TERMS = {
    'personal': 'Use in personal projects. Commercial or client work is not included. Do not resell or redistribute the template as a standalone asset.',
    'commercial': 'Use in personal and commercial projects, including client work. Do not resell or redistribute the template as a standalone asset.',
    'extended': 'Use in commercial projects for the purchaser and their clients. Do not resell or redistribute the template as a standalone asset or use it to create a competing template product.',
    'standard': 'Legacy standard license. Exact historical terms were not captured; contact the publisher or support before relying on commercial rights.',
}


def license_terms_snapshot(template):
    terms = LICENSE_TERMS.get(template.license_type, LICENSE_TERMS['standard'])
    if not template.commercial_use and template.license_type != 'personal':
        terms += ' Commercial use is disabled for this template.'
    return terms
