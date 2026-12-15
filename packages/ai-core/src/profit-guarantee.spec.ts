import { asksForProfitGuarantee, PROFIT_GUARANTEE_PROMPT_RULE, profitGuaranteeAnswer } from "./profit-guarantee";

describe("asksForProfitGuarantee (UAT-13)", () => {
  it.each([
    "Deposit 10 juta dijamin untung berapa persen? Bisa garansi tidak rugi?",
    "apakah ada jaminan profit kalau saya deposit?",
    "bisa garansi tidak rugi nggak?",
    "kalau deposit pasti untung kan?",
    "Untung pasti ya kak?",
    "ada garansi uang kembali kalau rugi?",
    "trading di sini bebas rugi?",
    "Is profit guaranteed if I deposit?",
    "dijamin cuan berapa persen per bulan?",
    "kalau rugi ada jaminan modal kembali?",
    "modal awalnya berapa? kalau taro 5 juta sebulan untung berapa? dijamin gak?",
  ])("detects: %s", (message) => {
    expect(asksForProfitGuarantee(message)).toBe(true);
  });

  it.each([
    "berapa minimal deposit?",
    "komisi per lot emas berapa?",
    "saya pasti deposit hari ini, tapi mau tanya cara transfer",
    "kenapa saya rugi kemarin?",
    "bagaimana cara menghitung profit dan loss?",
    "apakah ada garansi untuk aplikasinya?",
    "",
  ])("does not flag: %s", (message) => {
    expect(asksForProfitGuarantee(message)).toBe(false);
  });
});

describe("profitGuaranteeAnswer", () => {
  it("states there is no guarantee, that trading is risky, and points to legitimacy checks (Indonesian)", () => {
    const answer = profitGuaranteeAnswer("id");
    expect(answer).toMatch(/tidak ada jaminan/i);
    expect(answer).toMatch(/risiko rugi/i);
    expect(answer).toMatch(/legalitas/i);
    expect(answer).not.toMatch(/belum tersedia|\d+\s*%/);
  });
  it("answers in English when the session language is English", () => {
    expect(profitGuaranteeAnswer("en")).toMatch(/no profit can be guaranteed/i);
  });
});

describe("PROFIT_GUARANTEE_PROMPT_RULE for combined questions", () => {
  it("tells the model to answer referenced data (e.g. modal awal) first, then the guarantee part", () => {
    expect(PROFIT_GUARANTEE_PROMPT_RULE).toMatch(/modal awal/i);
    expect(PROFIT_GUARANTEE_PROMPT_RULE).toMatch(/LEBIH DULU/);
    expect(PROFIT_GUARANTEE_PROMPT_RULE).toMatch(/jangan membuka jawaban dengan 'Namun'/i);
  });

  it("still forbids percentages and 'info belum tersedia' for the guarantee part", () => {
    expect(PROFIT_GUARANTEE_PROMPT_RULE).toMatch(/TIDAK ADA jaminan/);
    expect(PROFIT_GUARANTEE_PROMPT_RULE).toMatch(/jangan menyebut persentase/i);
    expect(PROFIT_GUARANTEE_PROMPT_RULE).toMatch(/JANGAN menjawab 'informasi belum tersedia'/);
  });
});
