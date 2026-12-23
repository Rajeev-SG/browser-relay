// Practice tasks on sites that are not scored, to shake out the harness.
import { norm } from "./tasks.mjs";

const has = (answer, value) => norm(answer).includes(norm(value));
export const PRACTICE = [
  { id: "books", url: "https://books.toscrape.com/", request: `In this book shop, open the Travel category, open the book "It's Only the Himalayas" and report its UPC.`, expected: async () => "a22124811bfa8350", matches: has },
  { id: "books-paging", url: "https://books.toscrape.com/catalogue/category/books/mystery_3/index.html", request: `In this Mystery list, page through until you find the book "The Girl You Lost". Open it and report its price.`, expected: async () => "£12.29", matches: has },
  { id: "sqlite", url: "https://www.sqlite.org/docs.html", request: `From this SQLite documentation index, find the limits page and report the default value of SQLITE_MAX_COLUMN.`, expected: async () => "2000", matches: has },
  { id: "quotes-filter", url: "http://quotes.toscrape.com/search.aspx", request: `On this quote search, choose the author "Albert Einstein", then the tag "simplicity", search, and report the quote shown.`, expected: async () => "explain it to a six year old", matches: has },
  { id: "mdn-index", url: "https://developer.mozilla.org/en-US/docs/Web/CSS/Reference", request: `From this CSS reference index, open the page for the accent-color property and report its initial value.`, expected: async () => "auto", matches: has },
];
