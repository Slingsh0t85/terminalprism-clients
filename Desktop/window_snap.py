"""Frame geometry in global, top-left screen coordinates (including window decorations)."""


def near(point, anchor, moving=None):
    px, py = point
    x, y, w, h = anchor
    candidates = []
    if y <= py <= y + h:
        candidates.extend([("left", x - px), ("right", px - x - w)])
    if x <= px <= x + w:
        if py <= y + 9:  # Leave room for tab reordering.
            candidates.append(("top", y - py))
        candidates.append(("bottom", py - y - h))
    choices = [(edge, distance) for edge, distance in candidates if -28 <= distance <= 72]
    if choices:
        return min(choices, key=lambda item: abs(item[1]))[0]
    if moving:
        mx, my, mw, mh = moving
        if min(y + h, my + mh) - max(y, my) >= 60:
            if abs(mx + mw - x) <= 18:
                return "left"
            if abs(mx - x - w) <= 18:
                return "right"
        if min(x + w, mx + mw) - max(x, mx) >= 100:
            if abs(my + mh - y) <= 18:
                return "top"
            if abs(my - y - h) <= 18:
                return "bottom"
    return None


def frames(edge, anchor, incoming, bounds, minimum):
    """Slide the pair together before reducing either window along the shared axis."""
    horizontal = edge in ("left", "right")
    before = edge in ("left", "top")
    axis = 0 if horizontal else 1
    cross = 1 - axis
    start, space = bounds[axis], bounds[axis + 2]
    a, b = anchor[axis + 2], incoming[axis]
    if a + b > space:
        limit = min(minimum[axis], space // 2)
        a = min(max(space * a // (a + b), limit), space - limit)
        b = space - a
    first = max(start, min(anchor[axis] - (b if before else 0), start + space - a - b))
    pos_a, pos_b = (first + b, first) if before else (first, first + a)
    low, span = bounds[cross], bounds[cross + 2]
    size_a, size_b = min(anchor[cross + 2], span), min(incoming[cross], span)
    align = max(low, min(anchor[cross], low + span - max(size_a, size_b)))
    if horizontal:
        return (pos_a, align, a, size_a), (pos_b, align, b, size_b)
    return (align, pos_a, size_a, a), (align, pos_b, size_b, b)
