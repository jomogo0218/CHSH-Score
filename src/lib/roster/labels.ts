/** 名冊按鈕上的短班名 */
export function rosterChipLabel(className: string, grade: number): string {
  if (grade <= 3) {
    const m = /(\d+)班$/.exec(className);
    return m ? `${m[1]}班` : className;
  }
  return className.replace(/^高[一二三]/, "");
}
