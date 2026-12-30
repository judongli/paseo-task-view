"""Run with Python and Pillow to rebuild OfficeCat sprite strips and portrait sheet."""
from pathlib import Path
from base64 import b64encode
from io import BytesIO
from PIL import Image, ImageDraw, ImageFilter, ImageOps

HERE = Path(__file__).resolve().parent
INK, WHITE, PINK = '#382839', '#fffcf0', '#ff9090'
# coat, half-tone, markings, light, eyes
coats = [
    'ffac44 db692d ad4423 ffd577 629778',  # ginger
    'fff1d9 e3bea2 493645 fffff7 8cb949',  # calico
    'bc8760 895645 533742 e9ba82 a7cd58',  # tabby
    'f9eee6 d6bcb5 957876 fffdfa 56bafa',  # ragdoll
    'f5d9ae c6977d 63414a fff0ce 6bcafb',  # seal point
    '8595b0 59647e 46506d b9cade ffb437',  # British blue
    '534757 372f45 282538 786176 f8cd5c',  # tortie
    '394057 26243a 201d30 606880 98db90',  # tuxedo
    'f2b555 c46b32 85412b ffe194 6fbacc',  # spotted Bengal
    'fefbff c7cde6 a2a2c4 ffffff 58ced1',  # white
    'c1c8d4 85899f 52536f e7eef8 79b9a4',  # silver
    'cf7550 974736 6f3839 ffa067 8acc9d',  # cinnamon
]

def frame(i, phase):
    fur, shade, mark, light, iris = ['#'+v for v in coats[i].split()]
    canvas = Image.new('RGBA', (48,48))
    lift, wag = divmod(phase, 5)
    wag -= 2
    fluffy = i in (3,9,11)
    bib = i in (0,1,2,3,7,9,10,11)
    def layer():
        nonlocal img, d
        img = Image.new('RGBA',canvas.size)
        d = ImageDraw.Draw(img)
    def paint():
        mask = img.getchannel('A').filter(ImageFilter.MaxFilter(3))
        canvas.paste(INK, (0,0,48,48), mask)
        canvas.alpha_composite(img)
    def oval(x,y,w,h,c):
        d.ellipse((x-w,y-h,x+w,y+h),c)
    def poly(c,*pts):
        d.polygon(pts,c)
    def box(x,y,w,h,c):
        d.rectangle((x,y,x+w-1,y+h-1),c)
    img = d = None
    # Ground and tail. Bend progressively from the root to the tip.
    layer()
    oval(24,42,18,2,(63,30,50,50))
    canvas.alpha_composite(img)
    layer()
    paths = [
        [(30,38),(39,37),(42,30),(41,23),(37,21)],
        [(32,38),(41,35),(43,29),(42,26)],
        [(32,26),(38,18),(38,9),(34,6),(31,7)],
        [(30,36),(39,33),(41,24),(38,17)],
        [(26,39),(38,40),(42,36),(41,32)],
        [(28,38),(39,36),(42,31),(42,27)],
        [(30,38),(41,35),(42,30)],
        [(30,37),(40,34),(42,26),(39,22)],
        [(33,30),(41,24),(42,14),(39,10)],
        [(29,38),(40,34),(41,27),(38,23)],
        [(32,39),(42,34),(42,29)],
        [(30,37),(40,32),(40,19),(36,15)],
    ]
    path = paths[i]
    for j, ((a,b),(u,v)) in enumerate(zip(path,path[1:])):
        for k in range(8):
            t = k/8
            p = (j+t)/(len(path)-1)
            x = round(a+(u-a)*t+wag*1.6*p*p)
            x = min(x,42 if fluffy else 43)
            y = round(b+(v-b)*t-wag*p*p)
            c = mark if i==4 or int(p*7)%2 and i in (0,2,5,8,10,11) else fur
            if p>.76 and bib: c=WHITE
            r = 3 if fluffy else 2
            oval(x,y,r,r,c)
            box(x-r,y,1,1,shade)
    if i not in (6,9,10): paint()
    # Head anchor, torso centre, radii, front paws
    hx,hy,bx,by,r,h,feet = [
        (17,20,23,32,12,9,[13,21]),
        (15,27,26,34,16,7,[12,20]),
        (15,30,31,28,9,10,[6,15,34]),
        (19,19,23,32,13,10,[15,23]),
        (17,18,23,31,11,10,[14,20]),
        (18,24,24,33,14,9,[14,23]),
        (16,28,27,33,15,9,[13]),
        (17,20,22,32,12,9,[19,29]),
        (15,22,27,30,13,7,[9,21,34]),
        (20,19,24,32,11,10,[15,30]),
        (16,27,26,32,15,10,[12]),
        (17,24,26,33,14,8,[8,20]),
    ][i]
    hy -= lift
    layer()
    oval(bx,by,r,h,shade)
    oval(bx,by-1-lift,r,h-1+lift,fur)
    if i==2: poly(fur,(10,38),(25,21),(33,29),(20,40))
    if i in (1,6):
        oval(34,32,7,5,mark if i==1 else '#cf6638')
        oval(27,32,5,5,'#ef8838' if i==1 else shade)
    if i in (0,2,5,10,11):
        for x in range(bx+3,bx+r-1,4):
            y=by-h+2+(x-bx)//5-lift
            poly(mark,(x-2,y),(x+1,y),(x,y+5))
    if i==8:
        for x,y in [(27,26),(34,27),(31,31),(37,31),(25,32)]:
            oval(x,y,1,1,mark)
    if i in (0,3,4,5,7,9,11):
        oval(bx+5,36,6,5,shade)
        oval(bx+6,35,5,4,fur)
        box(bx+1,36,1,3,shade)
    if bib and i!=9:
        oval(hx+1,34,7,5,WHITE)
        if fluffy: poly(WHITE,(hx-9,31),(hx+10,30),(hx+5,36),(hx+4,35),(hx,40))
    for x in feet:
        if i in (2,8,11):
            d.line((x+4,32,x,40),shade,6)
            d.line((x+3,33,x,40),fur,4)
        oval(x,40,3,2,shade)
        oval(x,40,3,1,WHITE if bib else mark if i==4 else light)
        box(x,41,1,1,shade)
    paint()
    # Ears and face share an outline.
    layer()
    def shape(c,*points):
        poly(c,*[(hx+x,hy+y) for x,y in points])
    a = 13 if fluffy or i==5 else 11
    for s in (-1,1):
        e = a-1
        top = -14 if i in (4,8,11) else -11 if i in (5,6,10) else -13
        ear = mark if i in (3,4,10) or i==1 and s>0 else '#f79038' if i==1 else fur
        shape(ear,(s*e,-2),(s*e,top),(s*(e-2),top),(s*2,-6))
        shape(PINK,(s*(e-1),-4),(s*(e-1),top+2),(s*(e-5),-5))
        if fluffy: shape(ear,(s*e,1),(s*(e+3),1),(s*e,5),(s*(e+2),6),(s*6,8))
    oval(hx,hy,a,9,shade)
    oval(hx,hy-1,a,9,fur)
    box(hx-5,hy-9,8,1,light)
    if i in (0,2,5,8,10,11):
        for x in (-5,-1,3):
            shape(mark,(x-1,-8),(x+1,-8),(x+1,-5),(x,-3 if x==-1 else -5))
        for s in (-1,1):
            for y in (0,3): shape(mark,(s*(a-1),y-1),(s*(a-1),y+1),(s*(a-4),y))
    if i in (1,3,4,6):
        for s in (-1,1):
            c = '#fa9537' if i==1 and s<0 or i==6 and s>0 else mark
            oval(hx+s*5,hy-3,5 if i!=4 else 4,6 if i!=4 else 5,c)
        if i==4: oval(hx,hy+1,6,5,mark)
        elif i!=6: shape(WHITE,(-6,5),(0,-6),(5,5))
    f = hx - (3 if i in (2,8) else -3 if i==9 else 1)
    if bib or i==8:
        oval(f,hy+4,6,3,WHITE)
        if i==7: shape(WHITE,(-6,4),(-1,-4),(3,4))
    for s in (-1,1):
        x,y = f+s*5,hy
        if i in (2,6,10) or i==7 and s<0:
            box(x-2,y,5,1,INK)
            box(x-1,y+(1 if i!=7 else -1),3,1,INK)
        else:
            oval(x,y,2,3,'#231e30')
            box(x-1,y+1,3,2,iris if i!=9 or s<0 else '#ffbc47')
            box(x,y+1,1,1,INK)
            box(x-1,y-2,2,2,WHITE)
        box(x-1,hy+4,3,1,PINK)

    box(f-1,hy+2,3,1,PINK)
    box(f,hy+3,1,2,INK)
    for x in (f-2,f+1): box(x,hy+5,2,1,INK)
    if i==2: box(f-1,hy+6,3,2,PINK)
    paint()
    whiskers = ImageDraw.Draw(canvas)
    for s in (-1,1):
        for j in (0,2):
            x = hx+s*(a-2)
            whiskers.line((x,hy+2+j,x+4*s,hy+1+2*j), '#a69aaa' if i in (6,7) else '#69485a')
    if i==7:
        layer()
        oval(6,34,3,5,fur)
        oval(6,31,4,4,WHITE)
        oval(6,32,1,1,PINK)
        for x in (4,6,8): box(x,29,1,2,PINK)
        paint()
    if i in (6,9,10):
        layer()
        for k in range(26):
            x=36-k
            y=round(40-(k/6-2)**2+wag*(k/25)**3)
            oval(x,y,3,3,mark if i==10 and k//4%2 else shade)
            oval(x,y-1,2,2,WHITE if k>20 and i!=6 else fur)
        paint()
    return ImageOps.mirror(canvas) if i in (1,4,6,8,11) else canvas

sheet = Image.new('RGBA',(4*56,3*54),'#f6ebd8')
uris=[]
for i in range(12):
    strip = Image.new('RGBA',(480,48))
    for phase in range(10):
        cat=frame(i,phase)
        l,t,r,b=cat.getbbox()
        assert min(l,t,48-r,48-b)>0, (i,phase)
        strip.paste(cat,(48*phase,0))
        if phase==2: sheet.alpha_composite(cat,(4+i%4*56,3+i//4*54))
    buf=BytesIO()
    strip.save(buf,'PNG',optimize=True)
    uris.append('  "data:image/png;base64,'+b64encode(buf.getvalue()).decode()+'",')
(HERE.parent.parent/'client'/'office-cat-art.ts').write_text(
    '// Generated by assets/office-cats/draw.py\nexport const officeCatArt = [\n'+'\n'.join(uris)+'\n];\n')
sheet.resize((1344,972),Image.Resampling.NEAREST).save(HERE/'portrait.png')
