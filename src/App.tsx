import { ChangeEvent, PointerEvent, useMemo, useRef, useState } from 'react';
import { Download, FileText, PenLine, Plus, Trash2, Type, Upload } from 'lucide-react';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url,
).toString();

type Tool = 'signature' | 'initials' | 'text' | 'date';

type PageView = {
  index: number;
  width: number;
  height: number;
  imageUrl: string;
};

type Mark = {
  id: string;
  pageIndex: number;
  kind: Tool;
  text: string;
  fontFamily: string;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

type DragState =
  | { mode: 'move'; id: string; startX: number; startY: number; originalX: number; originalY: number }
  | {
      mode: 'resize';
      id: string;
      startX: number;
      startY: number;
      originalWidth: number;
      originalHeight: number;
    };

const fonts = [
  { label: 'Elegant', value: '"Brush Script MT", "Segoe Script", cursive' },
  { label: 'Classic', value: '"Lucida Handwriting", "Segoe Script", cursive' },
  { label: 'Smooth', value: '"Segoe Script", "Apple Chancery", cursive' },
  { label: 'Simple', value: '"Comic Sans MS", "Bradley Hand", cursive' },
];

const colors = ['#111111', '#1646a5', '#274c2f', '#7a1f2b'];

function readFileAsArrayBuffer(file: File) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

function fitTextToCanvas(
  context: CanvasRenderingContext2D,
  text: string,
  fontFamily: string,
  maxWidth: number,
  maxHeight: number,
) {
  let fontSize = Math.max(14, Math.floor(maxHeight));
  do {
    context.font = `${fontSize}px ${fontFamily}`;
    fontSize -= 2;
  } while (context.measureText(text).width > maxWidth && fontSize > 14);
  return fontSize + 2;
}

function getMarkFontSize(mark: Mark) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return Math.max(14, mark.height * 0.62);

  const heightRatio = mark.kind === 'signature' || mark.kind === 'initials' ? 0.62 : 0.56;
  return fitTextToCanvas(context, mark.text, mark.fontFamily, mark.width - 8, mark.height * heightRatio);
}

function renderMarkToPng(mark: Mark, scale = 3) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(mark.width * scale));
  canvas.height = Math.max(1, Math.round(mark.height * scale));
  const context = canvas.getContext('2d');

  if (!context) {
    throw new Error('Canvas is not available.');
  }

  context.scale(scale, scale);
  context.clearRect(0, 0, mark.width, mark.height);
  context.fillStyle = mark.color;
  context.textAlign = 'center';
  context.textBaseline = 'middle';

  const fontSize = getMarkFontSize(mark);
  context.font = `${fontSize}px ${mark.fontFamily}`;
  context.fillText(mark.text, mark.width / 2, mark.height / 2);

  return canvas.toDataURL('image/png');
}

function dataUrlToUint8Array(dataUrl: string) {
  const base64 = dataUrl.split(',')[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes: Uint8Array) {
  let binary = '';
  const chunkSize = 0x8000;

  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

function getInitials(name: string) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((part) => part[0]?.toUpperCase())
    .join('');

  return initials || 'TM';
}

export function App() {
  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [fileName, setFileName] = useState('');
  const [pages, setPages] = useState<PageView[]>([]);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [activeTool, setActiveTool] = useState<Tool>('signature');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fullName, setFullName] = useState(() => localStorage.getItem('pdf-signer-name') || '');
  const [customText, setCustomText] = useState('Approved');
  const [fontFamily, setFontFamily] = useState(fonts[0].value);
  const [color, setColor] = useState(colors[0]);
  const [isExporting, setIsExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState('');
  const [exportedPdf, setExportedPdf] = useState<{ url: string; fileName: string } | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const viewerRef = useRef<HTMLDivElement>(null);

  const selectedMark = useMemo(
    () => marks.find((mark) => mark.id === selectedId) ?? null,
    [marks, selectedId],
  );

  async function loadPdf(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    const bytes = await readFileAsArrayBuffer(file);
    const loadingTask = pdfjsLib.getDocument({ data: bytes.slice(0) });
    const pdf = await loadingTask.promise;
    const renderedPages: PageView[] = [];

    for (let pageIndex = 1; pageIndex <= pdf.numPages; pageIndex += 1) {
      const page = await pdf.getPage(pageIndex);
      const viewport = page.getViewport({ scale: 1.55 });
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');

      if (!context) {
        throw new Error('Canvas is not available.');
      }

      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvasContext: context, viewport }).promise;

      renderedPages.push({
        index: pageIndex - 1,
        width: canvas.width,
        height: canvas.height,
        imageUrl: canvas.toDataURL('image/png'),
      });
    }

    setPdfBytes(bytes);
    setFileName(file.name);
    setPages(renderedPages);
    setMarks([]);
    setSelectedId(null);
    setExportStatus('');
    setExportedPdf(null);
  }

  function saveName(nextName: string) {
    setFullName(nextName);
    localStorage.setItem('pdf-signer-name', nextName);
  }

  function getTextForTool(tool: Tool) {
    if (tool === 'signature') return fullName || 'Your Name';
    if (tool === 'initials') return getInitials(fullName);
    if (tool === 'date') return new Date().toLocaleDateString();
    return customText || 'Text';
  }

  function addMark(page: PageView) {
    const text = getTextForTool(activeTool);
    const baseWidth = activeTool === 'initials' ? 120 : activeTool === 'date' ? 150 : 240;
    const baseHeight = activeTool === 'text' || activeTool === 'date' ? 42 : 70;
    const mark: Mark = {
      id: crypto.randomUUID(),
      pageIndex: page.index,
      kind: activeTool,
      text,
      fontFamily: activeTool === 'text' || activeTool === 'date' ? 'Inter, Arial, sans-serif' : fontFamily,
      color,
      x: Math.max(24, page.width / 2 - baseWidth / 2),
      y: Math.max(24, page.height / 2 - baseHeight / 2),
      width: baseWidth,
      height: baseHeight,
    };

    setMarks((current) => [...current, mark]);
    setSelectedId(mark.id);
  }

  function updateSelected(patch: Partial<Mark>) {
    if (!selectedId) return;
    setMarks((current) => current.map((mark) => (mark.id === selectedId ? { ...mark, ...patch } : mark)));
  }

  function deleteSelected() {
    if (!selectedId) return;
    setMarks((current) => current.filter((mark) => mark.id !== selectedId));
    setSelectedId(null);
  }

  function beginMove(event: PointerEvent, mark: Mark) {
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    setSelectedId(mark.id);
    setDragState({
      mode: 'move',
      id: mark.id,
      startX: event.clientX,
      startY: event.clientY,
      originalX: mark.x,
      originalY: mark.y,
    });
  }

  function beginResize(event: PointerEvent, mark: Mark) {
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    setSelectedId(mark.id);
    setDragState({
      mode: 'resize',
      id: mark.id,
      startX: event.clientX,
      startY: event.clientY,
      originalWidth: mark.width,
      originalHeight: mark.height,
    });
  }

  function handlePointerMove(event: PointerEvent) {
    if (!dragState) return;

    setMarks((current) =>
      current.map((mark) => {
        if (mark.id !== dragState.id) return mark;
        const page = pages.find((item) => item.index === mark.pageIndex);
        if (!page) return mark;

        const deltaX = event.clientX - dragState.startX;
        const deltaY = event.clientY - dragState.startY;

        if (dragState.mode === 'move') {
          return {
            ...mark,
            x: Math.min(Math.max(0, dragState.originalX + deltaX), page.width - mark.width),
            y: Math.min(Math.max(0, dragState.originalY + deltaY), page.height - mark.height),
          };
        }

        return {
          ...mark,
          width: Math.min(Math.max(55, dragState.originalWidth + deltaX), page.width - mark.x),
          height: Math.min(Math.max(26, dragState.originalHeight + deltaY), page.height - mark.y),
        };
      }),
    );
  }

  async function exportPdf() {
    if (!pdfBytes) return;
    setIsExporting(true);
    setExportStatus('Preparing signed PDF...');

    try {
      const pdfDoc = await PDFDocument.load(pdfBytes.slice(0));
      const pdfPages = pdfDoc.getPages();

      for (const mark of marks) {
        const pageView = pages.find((page) => page.index === mark.pageIndex);
        const pdfPage = pdfPages[mark.pageIndex];
        if (!pageView || !pdfPage) continue;

        const imageBytes = dataUrlToUint8Array(renderMarkToPng(mark));
        const image = await pdfDoc.embedPng(imageBytes);
        const { width: pdfWidth, height: pdfHeight } = pdfPage.getSize();
        const scaleX = pdfWidth / pageView.width;
        const scaleY = pdfHeight / pageView.height;

        pdfPage.drawImage(image, {
          x: mark.x * scaleX,
          y: pdfHeight - (mark.y + mark.height) * scaleY,
          width: mark.width * scaleX,
          height: mark.height * scaleY,
        });
      }

      const output = await pdfDoc.save();
      const url = `data:application/pdf;base64,${uint8ArrayToBase64(output)}`;
      const downloadName = fileName.replace(/\.pdf$/i, '') + '-signed.pdf';

      setExportedPdf({ url, fileName: downloadName });
      setExportStatus(`Signed PDF is ready (${Math.round(output.byteLength / 1024)} KB).`);

      const link = document.createElement('a');
      link.href = url;
      link.download = downloadName;
      link.rel = 'noopener';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (error) {
      console.error(error);
      setExportStatus('Export failed. Try again, or reload the PDF and export once more.');
    } finally {
      setIsExporting(false);
    }
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brandIcon">
            <PenLine size={22} />
          </div>
          <div>
            <h1>PDF Signer</h1>
            <p>Private typed signatures</p>
          </div>
        </div>

        <label className="upload">
          <Upload size={18} />
          <span>{fileName || 'Choose PDF'}</span>
          <input type="file" accept="application/pdf" onChange={loadPdf} />
        </label>

        <div className="panel">
          <label>
            Full name
            <input value={fullName} onChange={(event) => saveName(event.target.value)} placeholder="Troy Miller" />
          </label>

          <label>
            Custom text
            <input value={customText} onChange={(event) => setCustomText(event.target.value)} />
          </label>

          <label>
            Signature font
            <select value={fontFamily} onChange={(event) => setFontFamily(event.target.value)}>
              {fonts.map((font) => (
                <option key={font.label} value={font.value}>
                  {font.label}
                </option>
              ))}
            </select>
          </label>

          <div className="swatches" aria-label="Ink color">
            {colors.map((item) => (
              <button
                className={item === color ? 'active' : ''}
                key={item}
                onClick={() => setColor(item)}
                style={{ backgroundColor: item }}
                title={item}
              />
            ))}
          </div>
        </div>

        <div className="tools">
          {([
            ['signature', PenLine, 'Signature'],
            ['initials', Type, 'Initials'],
            ['text', FileText, 'Text'],
            ['date', FileText, 'Date'],
          ] as const).map(([tool, Icon, label]) => (
            <button
              className={activeTool === tool ? 'selected' : ''}
              key={tool}
              onClick={() => setActiveTool(tool)}
            >
              <Icon size={18} />
              {label}
            </button>
          ))}
        </div>

        {selectedMark && (
          <div className="panel">
            <label>
              Selected text
              <input value={selectedMark.text} onChange={(event) => updateSelected({ text: event.target.value })} />
            </label>
            <button className="danger" onClick={deleteSelected}>
              <Trash2 size={17} />
              Delete selected
            </button>
          </div>
        )}

        <button className="export" disabled={!pdfBytes || marks.length === 0 || isExporting} onClick={exportPdf}>
          <Download size={18} />
          {isExporting ? 'Exporting...' : 'Export signed PDF'}
        </button>

        {(exportStatus || exportedPdf) && (
          <div className="exportResult" role="status">
            {exportStatus && <span>{exportStatus}</span>}
            {exportedPdf && (
              <>
                <a href={exportedPdf.url} download={exportedPdf.fileName}>
                  Download {exportedPdf.fileName}
                </a>
                <a href={exportedPdf.url} target="_blank" rel="noreferrer">
                  Open signed PDF
                </a>
              </>
            )}
          </div>
        )}
      </aside>

      <main className="workspace" ref={viewerRef} onPointerMove={handlePointerMove} onPointerUp={() => setDragState(null)}>
        {pages.length === 0 ? (
          <section className="emptyState">
            <FileText size={54} />
            <h2>Open a PDF to start</h2>
            <p>Your file stays in this browser. Add typed signatures, initials, dates, or text, then export a new PDF.</p>
          </section>
        ) : (
          <div className="pages">
            {pages.map((page) => (
              <section className="pageShell" key={page.index}>
                <div className="pageHeader">
                  <span>Page {page.index + 1}</span>
                  <button onClick={() => addMark(page)}>
                    <Plus size={16} />
                    Add {activeTool}
                  </button>
                </div>
                <div className="page" style={{ width: page.width, height: page.height }}>
                  <img src={page.imageUrl} alt={`Page ${page.index + 1}`} draggable={false} />
                  {marks
                    .filter((mark) => mark.pageIndex === page.index)
                    .map((mark) => (
                      <button
                        className={`mark ${selectedId === mark.id ? 'selected' : ''}`}
                        key={mark.id}
                        onPointerDown={(event) => beginMove(event, mark)}
                        style={{
                          color: mark.color,
                          fontFamily: mark.fontFamily,
                          left: mark.x,
                          top: mark.y,
                          width: mark.width,
                          height: mark.height,
                          fontSize: getMarkFontSize(mark),
                        }}
                      >
                        <span>{mark.text}</span>
                        <i onPointerDown={(event) => beginResize(event, mark)} />
                      </button>
                    ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
