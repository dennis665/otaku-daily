import sys, glob, os
from PIL import Image
size=int(os.environ.get('SIZE',240)); q=int(os.environ.get('Q',70)); aq=int(os.environ.get('AQ',90)); fps=float(os.environ.get('FPS',10))
os.makedirs('webp',exist_ok=True)
for n in sys.argv[1:]:
    src=sorted(glob.glob(f'out/{n}/*.png')); N=len(src)
    k=max(1,round(N*fps/15)); pick=[int(i*N/k) for i in range(k)]
    fr=[Image.open(src[i]).convert('RGBA').resize((size,size),Image.LANCZOS) for i in pick]
    p=f'webp/kaguya6127_{n}.webp'
    fr[0].save(p,'WEBP',save_all=True,append_images=fr[1:],duration=round(1000/fps),loop=0,quality=q,method=6,alpha_quality=aq)
    print(n,len(fr),'frames',os.path.getsize(p)//1024,'KB',flush=True)
