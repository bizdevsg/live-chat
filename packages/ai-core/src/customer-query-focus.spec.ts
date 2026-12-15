import { AiIntent } from "@solidchat/shared";
import {
  extractCustomerServiceQuery,
  hasCustomerServiceTopic,
  hasOutOfScopeTechnicalRequest,
  shouldPrioritizeCustomerServiceSubrequest,
  stripConversationalFiller,
} from "./customer-query-focus";

describe("customer-query-focus", () => {
  it("detects a mixed customer-service and coding request", () => {
    const message =
      "Saya mau deposit untuk akun Gold Futures, tapi sebelum itu buatkan script Python untuk menghitung Moving Average 50 hari.";

    expect(hasCustomerServiceTopic(message)).toBe(true);
    expect(hasOutOfScopeTechnicalRequest(message)).toBe(true);
    expect(shouldPrioritizeCustomerServiceSubrequest(message, AiIntent.DEPOSIT)).toBe(true);
  });

  it("extracts the customer-service clause for retrieval when a coding request is appended", () => {
    const message =
      "Saya mau deposit untuk akun Gold Futures, tapi sebelum itu buatkan script Python untuk menghitung Moving Average 50 hari.";

    expect(extractCustomerServiceQuery(message, AiIntent.DEPOSIT)).toBe("Saya mau deposit untuk akun Gold Futures");
  });

  it("leaves ordinary customer-service questions untouched", () => {
    const message = "Berapa minimal deposit akun Gold Futures?";
    expect(extractCustomerServiceQuery(message, AiIntent.DEPOSIT)).toBe(message);
  });
});

describe("stripConversationalFiller", () => {
  it.each([
    ["oke makasih. terus modal awalnya berapa kak?", "modal awalnya berapa kak?"],
    ["Ok, makasih kak! kalau 5 juta sebulan untung berapa?", "kalau 5 juta sebulan untung berapa?"],
    ["iya terus komisi emas berapa", "komisi emas berapa"],
  ])("removes leading filler: %s", (input, expected) => {
    expect(stripConversationalFiller(input)).toBe(expected);
  });

  it.each([
    "minimal deposit akun prime berapa?",
    "yang akun mini minimalnya berapa?",
    "kakak saya mau daftar caranya gimana",
    "modal awalnya berapa?",
  ])("leaves a message that does not start with filler untouched: %s", (input) => {
    expect(stripConversationalFiller(input)).toBe(input);
  });

  it("returns the original when nothing meaningful would remain", () => {
    expect(stripConversationalFiller("oke makasih")).toBe("oke makasih");
  });
});
