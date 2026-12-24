/**
 * True only in a development build (npm run build:dev) and in tests. `somark --doubao` and
 * `somark --workbuddy` then also honour SOMARK_AUTH_ORIGIN, to log in against a test deployment. Never publish a development build.
 */
declare const __DEV_BUILD__: boolean

declare module '@hyzyla/pdfium' {
  export class PDFiumLibrary {
    static init(): Promise<PDFiumLibrary>
    loadDocument(data: Buffer | Uint8Array): PDFiumDocument
    destroy(): void
  }
  export class PDFiumDocument {
    getPageCount(): number
    getPage(index: number): PDFiumPage
    destroy(): void
  }
  export class PDFiumPage {
    readonly width: number
    readonly height: number
    render(opts: { width: number; height: number }): Buffer
    destroy(): void
  }
}
