import sys
import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

def find(node, name, depth=0):
    if node is None or depth > 18:
        return None
    if node.get_name() == name:
        return node
    for index in range(node.get_child_count()):
        found = find(node.get_child_at_index(index), name, depth + 1)
        if found:
            return found
    return None

node = find(Atspi.get_desktop(0), sys.argv[1])
if not node:
    raise SystemExit("accessible node missing")
parents=[]
cur=node
for _ in range(20):
    if not cur:
        break
    parents.append(cur.get_role_name()+" "+cur.get_name())
    cur=cur.get_parent()
print(" > ".join(reversed(parents)))
if len(sys.argv) > 2 and sys.argv[2] == "states":
    states = node.get_state_set()
    print("visible", states.contains(Atspi.StateType.VISIBLE), "showing", states.contains(Atspi.StateType.SHOWING), "focused", states.contains(Atspi.StateType.FOCUSED))
if len(sys.argv) > 2 and sys.argv[2] == "activate":
    iface = node.get_action_iface()
    if not iface or iface.get_n_actions() < 1 or not iface.do_action(0):
        raise SystemExit("action refused")
    print("action accepted")
