// pdf.js ships no types for its worker module; importing it only sets globalThis.pdfjsWorker (src/lib/previews/render.ts)
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs';
