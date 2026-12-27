import { toBlob } from 'html-to-image'

// Use the actual recording surface so a cover keeps the same sprites, safe
// margins, line breaks and phase artwork as the clip.
export async function exportCover(element, vertical, title) {
  const [width,height] = vertical ? [1080,1920] : [1920,1080]
  await document.fonts.ready
  const blob = await toBlob(element, {
    style:{margin:'0',maxWidth:'none',transform:'none'},
    canvasWidth:width, canvasHeight:height, pixelRatio:1, skipFonts:true,
    backgroundColor:'#031015', cacheBust:false,
  })
  if (!blob) throw new Error('导出失败，请稍后重试')
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = title.replace(/[\\/:*?"<>|]/g,'') + '-' + width + 'x' + height + '.png'
  link.click()
  setTimeout(()=> URL.revokeObjectURL(url), 30000)
}
