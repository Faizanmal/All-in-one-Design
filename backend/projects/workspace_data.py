"""Keep independent workspace documents when the main canvas is saved."""


def preserve_workspace_data(previous, incoming):
    if not isinstance(previous, dict) or not isinstance(incoming, dict):
        return incoming
    retained = {key: previous[key] for key in ('vector_paths', 'whiteboard_elements')
                if key in previous and key not in incoming}
    return {**retained, **incoming}
