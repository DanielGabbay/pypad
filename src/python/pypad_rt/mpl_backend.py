"""Matplotlib backend that renders figures to PNG and ships them to the UI."""

import base64
import io

from matplotlib._pylab_helpers import Gcf
from matplotlib.backend_bases import FigureManagerBase
from matplotlib.backends.backend_agg import FigureCanvasAgg

from . import session as _session_mod


def show_all():
    managers = Gcf.get_all_fig_managers()
    for manager in managers:
        fig = manager.canvas.figure
        buf = io.BytesIO()
        fig.savefig(buf, format="png", dpi=max(fig.dpi, 144), bbox_inches="tight")
        _session = _session_mod.CURRENT
        if _session is not None:
            _session.flush()
            _session.send({
                "event": "plot",
                "png": base64.b64encode(buf.getvalue()).decode("ascii"),
                "title": fig.get_label() or f"Figure {manager.num}",
            })
    Gcf.destroy_all()


class FigureManagerPyPad(FigureManagerBase):
    @classmethod
    def pyplot_show(cls, *, block=None):
        show_all()

    def show(self):
        show_all()


class FigureCanvasPyPad(FigureCanvasAgg):
    manager_class = FigureManagerPyPad


FigureCanvas = FigureCanvasPyPad
FigureManager = FigureManagerPyPad
