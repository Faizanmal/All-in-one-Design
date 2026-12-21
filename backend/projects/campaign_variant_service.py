"""Safe copy-link operations for editable campaign variants."""
import copy
import hashlib
import uuid


TEXT_TYPES = {'text', 'i-text', 'itext', 'textbox'}
MAX_NODES = 5000
MAX_DEPTH = 32


def _root_collection(document):
    if not isinstance(document, dict):
        raise ValueError('Design data must be an object.')
    for key in ('elements', 'objects', 'components'):
        if isinstance(document.get(key), list) and document[key]:
            return key, document[key]
    for key in ('objects', 'elements', 'components'):
        if isinstance(document.get(key), list):
            return key, document[key]
    raise ValueError('Design data has no supported editable object list.')


def _walk(items, parent_path=(), depth=0, counter=None):
    counter = counter if counter is not None else [0]
    if depth > MAX_DEPTH:
        raise ValueError('Campaign copy nesting exceeds the safe depth limit.')
    for index, item in enumerate(items):
        counter[0] += 1
        if counter[0] > MAX_NODES:
            raise ValueError('Campaign copy traversal exceeds the safe layer limit.')
        if not isinstance(item, dict):
            raise ValueError('Campaign data contains a malformed editable layer.')
        path = (*parent_path, index)
        yield item, path
        children = item.get('objects') if isinstance(item.get('objects'), list) else item.get('children')
        if isinstance(children, list):
            yield from _walk(children, path, depth + 1, counter)


def _is_text(node):
    return str(node.get('type', node.get('component_type', ''))).lower() in TEXT_TYPES and isinstance(node.get('text'), str)


def collect_shared_copy_map(document):
    collection, roots = _root_collection(document)
    result = {}
    for node, path in _walk(roots):
        if not _is_text(node):
            continue
        copy_id = str(uuid.uuid4())
        result[copy_id] = {
            'collection': collection,
            'source_path': list(path),
            'source_node_id': node.get('id') if isinstance(node.get('id'), str) else None,
            'source_text_sha256': hashlib.sha256(node['text'].encode('utf-8')).hexdigest(),
            'label': f'Text {path[-1] + 1}',
        }
    return result


def _at_path(document, collection, path):
    _, items = _root_collection(document)
    if collection not in document or not isinstance(document[collection], list):
        raise ValueError('Campaign variant no longer has the linked editable layer collection.')
    items = document[collection]
    node = None
    for depth, index in enumerate(path):
        if not isinstance(index, int) or index < 0 or index >= len(items):
            raise ValueError('A linked campaign copy was deleted or moved; no projects were updated.')
        node = items[index]
        if not isinstance(node, dict):
            raise ValueError('A linked campaign copy is malformed; no projects were updated.')
        if depth < len(path) - 1:
            items = node.get('objects') if isinstance(node.get('objects'), list) else node.get('children')
            if not isinstance(items, list):
                raise ValueError('A linked campaign copy was moved; no projects were updated.')
    return node


def tag_variant_shared_copies(document, copy_map):
    """Add a serializable copy ID to each generated variant text layer only."""
    tagged = copy.deepcopy(document)
    for copy_id, entry in copy_map.items():
        node = _at_path(tagged, entry['collection'], entry['source_path'])
        if not _is_text(node):
            raise ValueError('A source copy layer is no longer editable text.')
        node['campaign_shared_copy_id'] = copy_id
    return tagged


def set_source_copy_text(document, entry, text):
    updated = copy.deepcopy(document)
    node = _at_path(updated, entry['collection'], entry['source_path'])
    if not _is_text(node) or (entry.get('source_node_id') and node.get('id') != entry['source_node_id']):
        raise ValueError('The source copy changed after this campaign was created; no projects were updated.')
    if not entry.get('source_node_id') and entry.get('source_text_sha256'):
        current_hash = hashlib.sha256(node['text'].encode('utf-8')).hexdigest()
        if current_hash != entry['source_text_sha256']:
            raise ValueError('The source copy changed after this campaign was created; review and refresh the linked variants.')
    node['text'] = text
    return updated


def set_variant_copy_text(document, copy_id, text):
    updated = copy.deepcopy(document)
    collection, roots = _root_collection(updated)
    matches = [node for node, _ in _walk(roots) if node.get('campaign_shared_copy_id') == copy_id]
    if len(matches) != 1 or not _is_text(matches[0]):
        raise ValueError('A linked copy is missing or duplicated; no projects were updated.')
    matches[0]['text'] = text
    return updated
