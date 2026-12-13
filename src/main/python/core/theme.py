from PySide6.QtGui import QColor, QFont, QPalette
from PySide6.QtWidgets import QMainWindow


def apply_theme(window: QMainWindow) -> None:
    palette = QPalette()
    colors = {
        QPalette.ColorRole.Window: "#10161e",
        QPalette.ColorRole.WindowText: "#eaf0f6",
        QPalette.ColorRole.Base: "#151e28",
        QPalette.ColorRole.AlternateBase: "#192430",
        QPalette.ColorRole.Text: "#eaf0f6",
        QPalette.ColorRole.Button: "#253342",
        QPalette.ColorRole.ButtonText: "#eaf0f6",
        QPalette.ColorRole.Highlight: "#f6bb64",
        QPalette.ColorRole.HighlightedText: "#161c24",
        QPalette.ColorRole.PlaceholderText: "#8e9eaf",
    }
    for role, color in colors.items():
        palette.setColor(role, QColor(color))
    window.setPalette(palette)
    window.setFont(QFont("Segoe UI", 10))
    window.setStyleSheet(
        """
        QMainWindow, QWidget#workspace, QWidget#scrollContent {
            background: #10161e; color: #eaf0f6;
        }
        QLabel { color: #eaf0f6; }
        QLabel[kind="muted"] { color: #abb9c9; }
        QLabel[kind="accent"] { color: #f6bb64; font-weight: 600; }
        QLabel[kind="brand"] { font-size: 21px; font-weight: 700; }
        QLabel[kind="title"] { font-size: 30px; font-weight: 700; }
        QLabel[kind="section"] { font-size: 17px; font-weight: 650; }
        QLabel[kind="status"] {
            color: #f6bb64; background: #2e2822; border: 1px solid #55422c;
            border-radius: 6px; padding: 5px 10px; font-weight: 600;
        }
        QLabel[kind="status"][state="clean"] {
            color: #9bd6b7; background: #1d312d; border-color: #37534c;
        }
        QLabel[kind="status"][state="empty"] {
            color: #b6c4d2; background: #222c37; border-color: #39495b;
        }
        QFrame#header { background: #19232f; border-bottom: 1px solid #303d4d; }
        QFrame#fileBar { background: #141d27; border-bottom: 1px solid #273543; }
        QFrame#sidebar { background: #141d27; border-right: 1px solid #273543; }
        QFrame[card="true"] { background: #19232f; border: 1px solid #303d4d; border-radius: 11px; }
        QGroupBox[card="true"] {
            background: #19232f; border: 1px solid #303d4d; border-radius: 11px;
            margin-top: 12px; padding-top: 8px; color: #eaf0f6; font-weight: 650;
        }
        QGroupBox[card="true"]::title { subcontrol-origin: margin; left: 16px; padding: 0 6px; }
        QPushButton, QToolButton {
            background: #253342; border: 1px solid #3b4b60; border-radius: 6px;
            color: #eaf0f6; padding: 7px 12px; font-weight: 600; min-height: 19px;
        }
        QPushButton:hover, QToolButton:hover { background: #334559; }
        QPushButton:pressed, QToolButton:pressed { background: #1c2834; }
        QPushButton:focus, QToolButton:focus { border-color: #f6bb64; }
        QPushButton:disabled, QToolButton:disabled {
            color: #7d8c9c; background: #202a35; border-color: #303e4d;
        }
        QPushButton[kind="primary"] {
            background: #f6bb64; color: #191c24; border-color: #f6bb64;
        }
        QPushButton[kind="primary"]:hover { background: #ffd18e; }
        QPushButton[kind="primary"]:focus { border-color: #fff2d6; }
        QPushButton[kind="primary"]:disabled {
            background: #38342e; color: #aa9b85; border-color: #514838;
        }
        QPushButton[kind="nav"] {
            text-align: left; padding: 11px 14px; background: transparent;
            color: #abb9c9; border: 1px solid transparent;
        }
        QPushButton[kind="nav"]:hover { background: #223141; color: #ffffff; }
        QPushButton[kind="nav"]:checked {
            background: #302921; color: #ffd294; border: 1px solid #604b34;
        }
        QPushButton[kind="nav"]:focus { border-color: #f6bb64; }
        QLineEdit, QComboBox {
            background: #111a24; color: #eaf0f6; border: 1px solid #3a4b60;
            border-radius: 6px; padding: 6px 9px; min-height: 18px;
            selection-background-color: #f6bb64; selection-color: #161c24;
        }
        QLineEdit:focus, QComboBox:focus { border-color: #f6bb64; }
        QLineEdit:disabled, QComboBox:disabled { color: #8e9eaf; border-color: #2a3848; }
        QComboBox::drop-down { width: 23px; border: none; }
        QComboBox::down-arrow { image: none; }
        QComboBox QAbstractItemView { background: #192430; color: #eaf0f6; }
        QTreeWidget, QListWidget {
            background: #111a24; color: #eaf0f6; border: 1px solid #354658; border-radius: 7px;
            padding: 4px; outline: none; alternate-background-color: #16212d;
        }
        QTreeWidget::item, QListWidget::item { min-height: 28px; padding: 2px 6px; }
        QTreeWidget::item:hover, QListWidget::item:hover { background: #233344; }
        QTreeWidget::item:selected, QListWidget::item:selected {
            background: #f6bb64; color: #161c24;
        }
        QHeaderView::section {
            background: #222f3e; color: #c9d4df; border: none; padding: 6px 8px;
        }
        QScrollArea { border: none; background: #10161e; }
        QScrollBar:vertical { width: 11px; background: #111a24; }
        QScrollBar::handle:vertical { background: #46596d; border-radius: 4px; min-height: 25px; }
        QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical { height: 0; }
        QStatusBar { background: #141d27; color: #b6c4d2; border-top: 1px solid #273543; }
        QMenu { background: #192430; color: #eaf0f6; border: 1px solid #3b4b60; }
        QMenu::item { padding: 7px 24px 7px 10px; }
        QMenu::item:selected { background: #f6bb64; color: #161c24; }
        QMenu::item:disabled { color: #8190a0; }
        QSplitter::handle { background: #10161e; }
        """
    )
