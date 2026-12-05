# -*- coding: utf-8 -*-
"""Bring a finished led-rings piece onto this tool, in this tool's own format.

The repo holds the choreography as TypeScript: a song file with the beat grid,
a `section("name", {start, end})` per part measured in BEATS, and a layers file
describing the colour, background, transition and motion layers. This turns one
of those into a Section Splitter project - sections on the real beat grid, the
moments inside them as points of interest, and the direction written out so it
can be read and argued with rather than read as code.

The section spans are taken from the source with the constants resolved by
hand, each one noted below, because resolving TypeScript constants properly
would be a compiler, not an importer.
"""
import json, io
from pathlib import Path

def _repo():
    """The led-rings repo, whether this tool sits inside it or beside it."""
    here = Path(__file__).resolve().parent
    for cand in (here.parent, here.parent / 'led-rings', here.parent.parent / 'led-rings'):
        if (cand / 'src' / 'songs').is_dir():
            return cand
    return here.parent / 'led-rings'

REPO = _repo()
OUT = Path(__file__).resolve().parent / 'projects'

# In beats, from shemesh.ts. The gaps between parts are real: the piece hands
# over from one to the next across them, so they are kept as their own sections.
SECTIONS = [
    (0,   64,  'sun shine'),
    (64,  116, 'sun up'),
    (116, 122, 'handover'),       # sun up fades out while night fades in
    (122, 140, 'night'),
    (140, 192, 'party'),
    (192, 260, 'verse 1'),
    (260, 264, 'lead in 1'),
    (264, 328, 'chorus 1'),
    (328, 368, 'party 2'),
    (368, 400, 'verse 2'),
    (400, 408, 'lead in 2'),
    (408, 472, 'chorus 2'),
    (472, 532, 'party 3'),
    (532, 536, 'lead in 3'),
    (536, 564, 'party 4'),
    (564, 568, 'lead in 4'),
    (568, 628, 'chorus 3'),
    (628, 704, 'party 5'),
]

# The moments the code singles out, in beats.
POIS = [
    (28,  'stars fade'),  (36,  'stars gone'),  (60,  'first sun'),
    (84,  'dark rays'),   (96,  'rays end'),
    (228, 'sea'),         (232, 'hey'),         (236, 'pass'),
    (240, 'window'),      (244, 'tree'),        (248, 'curtain'),
    (252, 'sun back'),
    (296, 'rays'),        (297, 'confetti'),    (312, 'fill'),
    (370, 'eye wakes'),   (371, 'eye closes'),  (373, 'asleep'),
    (378, 'eye back'),    (383, 'raise'),       (386, 'raised'),
    (389, 'pushed in'),
    (440, 'rays 2'),      (456, 'fill 2'),
    (670, 'yellow wave'),
]

NOTES = {
 'sun shine':
   'זריחה. הטבעות מתחילות שחורות לגמרי, ועליהן נדלקים כוכבים לבנים. השמיים על כל '
   'הטבעת הגדולה כחולים־כהים למעלה וסגולים־אדמדמים למטה, ומתבהרים לאט מאוד מהשחור, '
   'חזק יותר למטה. ככל שמתבהר הצבעים החמים מטפסים כלפי מעלה: התחתית הופכת לאדום, '
   'כתום וצהוב, והחלק העליון עובר מכחול דרך סגול לכתום אדמדם. הגוון רק מתחמם, '
   'אף פעם לא מתקרר. בארבעת הביטים האחרונים השמיים מתעמעמים ומתאחדים לשמיים של הסקשן הבא.',
 'sun up':
   'השמש עוברת בשמיים. השמיים הכתומים־אדמדמים נשארים על כל טבעת, מעומעמים, וכדי '
   'שלא ירגישו סטטיים נחש איטי באורך חצי מהפיקסלים עובר פעם בשמונה ביטים ומרים '
   'בעדינות את מה שהוא מכסה לבהירות מלאה ובחזרה. מעל זה השמש עצמה: כל שמונה ביטים '
   'נדלקת הטבעת הבאה, מטבעת 9 מעל הראש ועד טבעת 1 — היא מטפסת משמאל אל הפסגה.',
 'handover':
   'מסירה. השמש שוקעת והלילה עולה באותם שישה ביטים — זה לא חתך אלא חפיפה.',
 'night':
   'לילה. טבעות 1–6 הופכות ללבן בבהירות רבע (הירח), טבעות 7 ו-8 כבות, וטבעות 9–12 '
   'כבות תחת כוכבים לבנים. הכיבוי נעשה בעדינות ושומר על צבע השמיים — להלבין קודם '
   'היה נראה כמו הבזק — והבהירות יורדת על חצי קוסינוס.',
 'party':
   'יוצאים מנושא השמש אל סצנה צבעונית סביב כחול. כל טבעת בצבע מלא אחד, שונה מעט '
   'משכנתה — שנים־עשר גוונים מציאן לסגול. מתחיל חשוך לביט אחד ונפתח על פני שלושה. '
   'אחר כך מואר רק חלון שנע על הרדיוס: כל שמונה ביטים הקצוות מחליפים דרך תנועה, '
   'והטבעות מסונכרנות בקבוצות של 2, 4 או 6.',
 'verse 1':
   'הדופק: בכל אחד מארבעת הביטים של התיבה חלק מהטבעות מורם מחצי בהירות לבהירות '
   'מלאה, בתבנית אחרת בכל תיבה — ממלא, מרוקן או נע סביב. מעל זה רצים הרגעים של '
   'הבית: הים, ה"היי", המסירה, החלון, העץ, הווילון, וחזרת השמש.',
 'lead in 1': 'תיבה של מעבר אל הפזמון.',
 'chorus 1':
   'הכול חשוך חוץ ממה שהאפקטים מרימים. בשני ביטי הפתיחה כל טבעת בבהירות מלאה כדי '
   'שהברק יכה לתוכה. אחר כך אור מקיף את הטבעת הגדולה: בכל טבעת חלון לאורך הרדיוס '
   'מהצד הפנימי החוצה, שקצהו מתנדנד על סינוס הלוך ושוב — האור גדל מהפנים אל כל '
   'הטבעת ומתכווץ בחזרה. כל טבעת מפגרת אחרי קודמתה בשתים־עשרה מהמחזור, כך שהאור '
   'הגדול ביותר נוסע סביב הטבעת הגדולה. בהמשך נכנסים הקרניים, הקונפטי והמילוי.',
 'party 2':
   'כל טבעת בכחול המסיבה, בבהירות אפס — חושך חוץ מהנחשים. כל שתי תיבות סוג נחש '
   'אחר, שניים על אותו מקטע: אחד מקיף אותו בכל ביט ואחד בכל תיבה, כל אחד בהיר '
   'בראשו ודועך לאורך הזנב. הטבעות מסונכרנות בקבוצות של 2, 4 או 6, כך שהנחשים '
   'מתגלגלים סביב הטבעת הגדולה.',
 'verse 2':
   'הטבעת הגדולה היא עין, והטבעות העליונה והתחתונה הן העפעפיים. הבית נפתח חשוך '
   'יותר, ומעליו "התעוררות" ו"הירדמות" כבהירות: העין נפקחת מקו האמצע החוצה אל '
   'למעלה ולמטה, נעצמת, ישנה, וחוזרת. אחר כך הרמה ודחיפה פנימה.',
 'lead in 2': 'שתי תיבות של מעבר אל הפזמון השני.',
 'chorus 2':
   'הצביעה של פזמון 1 — ליבה כתומה אל שוליים אדומים לאורך הרדיוס — בבהירות אפס. '
   'במקום הברק יש כאן שתי הכאות פתיחה, וכל אחת מכניסה חלק מהפזמון ומקפיאה אותו עד '
   'שהפזמון מתחיל ואז הוא ממשיך משם: הראשונה מביאה את הניצוצות האדומים, השנייה את '
   'הטבעות שנעות על הרדיוס.',
 'party 3':
   'כל טבעת בצבע שמש מלא אחד, בבהירות אפס. טבעת קטנה שלמה מוארת בכל רגע: נחש '
   'באורך טבעת קטנה בדיוק רץ סביב הטבעת הגדולה ומרים כל טבעת קטנה לבהירות מלאה '
   'בתורה, במהירות קבועה — כל טבעת קטנה מוארת אותו משך זמן, גם אלה שבקצוות.',
 'lead in 3': 'תיבה של מעבר.',
 'party 4':
   'הצבע בבהירות אפס — חושך חוץ ממה שהנקודה מרימה. נקודה אחת צועדת קדימה מטבעת '
   'קטנה לטבעת קטנה, חצי ביט לכל צעד, ומקיפה את הטבעת הגדולה הקפה אחר הקפה. '
   'הנקודה קצרה מאוד, כמעט בלי זנב.',
 'lead in 4':
   'שני הביטים שלפני הפזמון מציגים את צבעיו בשתי קבוצות: בביט הראשון הטבעות '
   'האי־זוגיות נדלקות בצבעי הפתיחה של הפזמון, בשני הזוגיות; כל אחת מבזיקה '
   'בבהירות מלאה ומתיישבת על כמחצית.',
 'chorus 3':
   'הטבעות מחולקות לארבעה משולשים, וכל משולש יורה קרן לאורך הרדיוס מהצד הפנימי '
   'החוצה מעבר לשוליים — משולש אחד בכל ביט, כך שהמשולש מסתובב סביב הטבעת הגדולה '
   'על הביטים. מתחת לקרניים שלושה נחשים פרושים אחיד על כל טבעת, הקפה בכל שתי תיבות.',
 'party 5':
   'מהביט שבו גל צהוב בהיר עובר החוצה לאורך הרדיוס, הסצנה הופכת צהובה עד הסוף. '
   'הגל מרים לבהירות מלאה את הפיקסלים שהוא עובר, בהיר ביותר בחזיתו, מהצד הפנימי '
   'של כל טבעת אל מעבר לשוליה.',
}


def main():
    song = json.load(io.open(REPO / 'src/songs/shemesh.json', encoding='utf-8'))['song']
    beats = song['beatTimestampsMs']
    gap = beats[-1] - beats[-2]

    def at(b):
        """Beat number -> ms, carrying the last spacing past the end of the grid."""
        if b < len(beats):
            return int(beats[b])
        return int(beats[-1] + (b - len(beats) + 1) * gap)

    bounds = [at(SECTIONS[0][0])] + [at(e) for _, e, _ in SECTIONS]
    labels = [n for _, _, n in SECTIONS]
    notes = [NOTES.get(n, '') for n in labels]
    pois = [{'ms': at(b), 'label': n, 'kind': 'cue'} for b, n in POIS]

    layers = json.load(io.open(REPO / 'src/songs/shemesh.layers.json', encoding='utf-8'))
    counts = {k: len(v.get('layers', [])) for k, v in layers.items()}

    proj = {
        'id': 'Shemesh', 'name': 'Shemesh (from led-rings)',
        'songPath': None, 'songFile': None,
        'durationMs': int(song['lengthSeconds'] * 1000),
        'estimatedBpm': int(round(song['bpm'])), 'barOffsetBeats': 0,
        'beatsMs': beats, 'boundariesMs': bounds, 'labels': labels, 'labelEdits': [],
        'pois': pois, 'presets': [], 'streams': {}, 'muteOff': True, 'stems': [],
        'notes': notes, 'streamNotes': {}, 'elements': [], 'plan': None,
        'sections': [{'index': i, 'label': l, 'startMs': bounds[i], 'endMs': bounds[i + 1]}
                     for i, l in enumerate(labels)],
        'importedFrom': {
            'repo': 'led-rings', 'song': 'shemesh.ts', 'layers': counts,
            'audio': song.get('audioFilePath'),
            'note': "section spans and moments read from shemesh.ts; "
                    "the beat grid is the repo's own",
        },
    }
    out = OUT / 'Shemesh.json'
    json.dump(proj, io.open(out, 'w', encoding='utf-8'), ensure_ascii=False)
    print(f'{len(labels)} sections, {len(pois)} points, {len(beats)} beats')
    print(f'sections span {bounds[0] / 1000:.2f}s .. {bounds[-1] / 1000:.2f}s '
          f'of a {song["lengthSeconds"]}s song')
    print(f'layers in the repo: {counts}')
    print(f'audio the repo names: {song.get("audioFilePath")}')
    print(f'wrote {out}')


if __name__ == '__main__':
    main()
