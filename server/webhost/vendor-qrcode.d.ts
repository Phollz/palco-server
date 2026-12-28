export default function qrcode(type: number, level: 'L' | 'M' | 'Q' | 'H'): { addData(text: string): void; make(): void; createDataURL(cell?: number, margin?: number): string };
