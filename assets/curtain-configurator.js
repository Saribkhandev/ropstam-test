if (!customElements.get('curtain-configurator')) {
  customElements.define(
    'curtain-configurator',
    class CurtainConfigurator extends HTMLElement {
      connectedCallback() {
        const configElement = this.querySelector('[data-config]');
        if (!configElement || this.config) return;

        this.config = JSON.parse(configElement.textContent);
        this.tiers = this.config.tiers.map(CurtainPricing.normalizeTier);

        this.form = this.querySelector('form');
        this.widthInput = this.querySelector('[data-width]');
        this.dropSelect = this.querySelector('[data-drop]');
        this.message = this.querySelector('[data-message]');
        this.hint = this.querySelector('[data-hint]');
        this.price = this.querySelector('[data-price]');
        this.button = this.querySelector('[data-submit]');
        this.buttonLabel = this.querySelector('[data-submit-label]');
        this.spinner = this.querySelector('.loading__spinner');

        this.form.addEventListener('input', (event) => this.update({ typing: event.target === this.widthInput }));
        this.form.addEventListener('change', () => this.update());
        this.form.addEventListener('submit', (event) => this.onSubmit(event));
        this.querySelectorAll('[data-thumbnail]').forEach((thumbnail) =>
          thumbnail.addEventListener('click', () => this.showMedia(thumbnail.dataset.thumbnail))
        );

        // The browser can restore form values after a back navigation without firing input events.
        this.onPageShow = () => this.update();
        window.addEventListener('pageshow', this.onPageShow);
        this.update();
      }

      // The theme editor replaces this element on every setting change.
      disconnectedCallback() {
        window.removeEventListener('pageshow', this.onPageShow);
      }

      get fabricInput() {
        return this.form.querySelector('[data-fabric]:checked');
      }

      getSelection() {
        const { strings, variants, checkPrices } = this.config;
        const fabric = this.fabricInput;
        const drop = this.dropSelect.value;
        const result = this.widthInput.validity.badInput
          ? { status: 'not_whole' }
          : CurtainPricing.resolveWidth(this.widthInput.value, this.tiers);

        if (result.status !== 'ok') {
          return { status: result.status, message: strings[result.status], label: strings.enter_width };
        }

        const { width, tier } = result;
        const unavailable = { status: 'unavailable', message: strings.unavailable, label: strings.unavailable_label };
        const variant =
          fabric && CurtainPricing.findVariant(variants, { colour: fabric.value, drop, panels: tier.panels });
        if (!variant) {
          return { ...unavailable, reason: `No variant for ${fabric?.value} / ${drop} / ${tier.panels} panel(s).` };
        }

        // Shopify charges the variant price, so never offer a line whose variant disagrees with the pricing rules.
        const calculated = CurtainPricing.calculatePrice(tier, this.dropSelect.selectedIndex);
        if (checkPrices && calculated !== variant.price) {
          return {
            ...unavailable,
            reason: `Pricing tier gives ${calculated / 100} but variant ${variant.id} costs ${variant.price / 100}. Run the setup script to sync variant prices.`,
          };
        }

        if (!variant.available) {
          return { status: 'sold_out', message: '', label: strings.sold_out, price: variant.formattedPrice };
        }

        return {
          status: 'ok',
          message: '',
          price: variant.formattedPrice,
          label: strings.add_to_cart.replace('[price]', () => variant.formattedPrice),
          lineItem: CurtainPricing.buildLineItem({ variantId: variant.id, width, drop, panels: tier.panels }),
        };
      }

      update({ typing = false } = {}) {
        const selection = this.getSelection();
        this.selection = selection;

        // "1" is on the way to "180", so wait until the customer leaves the field before calling it too small.
        const quiet = selection.status === 'empty' || (typing && selection.status === 'too_small');
        this.setMessage(quiet ? '' : selection.message, !quiet && this.isWidthError(selection.status));

        this.setText(this.price, selection.price || this.config.fromPrice);
        this.setText(this.buttonLabel, selection.label);
        if (!this.loading) this.button.setAttribute('aria-disabled', String(selection.status !== 'ok'));
        if (selection.reason) this.reportSetupProblem(selection.reason);

        this.updateFabric();
      }

      isWidthError(status) {
        return ['empty', 'not_whole', 'too_small', 'too_large', 'no_tier'].includes(status);
      }

      // Skipping identical text stops aria-live from repeating an unchanged price.
      setText(element, text) {
        if (element.textContent !== text) element.textContent = text;
      }

      setMessage(text, isWidthError = false) {
        this.setText(this.message, text);
        this.hint.hidden = Boolean(text);
        this.widthInput.setAttribute('aria-invalid', String(isWidthError));
      }

      updateFabric() {
        const fabric = this.fabricInput;
        if (!fabric || fabric === this.currentFabric) return;
        this.currentFabric = fabric;

        this.setText(this.querySelector('[data-fabric-name]'), fabric.value);
        this.querySelector('[data-preview]')?.style.setProperty('--fabric-colour', fabric.dataset.colour);

        const variant = this.config.variants.find(({ colour, mediaId }) => colour === fabric.value && mediaId);
        if (variant) this.showMedia(variant.mediaId);
      }

      showMedia(mediaId) {
        const id = String(mediaId);
        const images = [...this.querySelectorAll('[data-media]')];
        if (!images.some((image) => image.dataset.media === id)) return;

        images.forEach((image) =>
          image.classList.toggle('curtain-configurator__image--active', image.dataset.media === id)
        );
        this.querySelectorAll('[data-thumbnail]').forEach((thumbnail) => {
          const isActive = thumbnail.dataset.thumbnail === id;
          thumbnail.classList.toggle('curtain-configurator__thumbnail--active', isActive);
          thumbnail.setAttribute('aria-current', String(isActive));
        });
      }

      reportSetupProblem(reason) {
        if (reason === this.reportedReason) return;
        this.reportedReason = reason;
        console.warn(`[curtain-configurator] ${reason}`);

        const notice = this.querySelector('[data-setup-notice]');
        if (!notice) return;
        notice.textContent = reason;
        notice.hidden = false;
      }

      async onSubmit(event) {
        event.preventDefault();
        if (this.loading) return;

        this.update();
        const { status, message, lineItem } = this.selection;
        if (status !== 'ok') {
          this.setMessage(message, this.isWidthError(status));
          if (this.isWidthError(status)) this.widthInput.focus();
          return;
        }

        this.setLoading(true);
        try {
          await this.addToCart(lineItem);
        } catch (error) {
          console.error(error);
          this.setMessage(error.customerMessage || window.cartStrings.error);
        } finally {
          this.setLoading(false);
        }
      }

      async addToCart(lineItem) {
        const cart = document.querySelector('cart-notification') || document.querySelector('cart-drawer');
        const payload = { ...lineItem };

        // Bundled section rendering: the add response already contains the refreshed cart markup.
        if (cart) {
          payload.sections = cart.getSectionsToRender().map(({ id }) => id);
          payload.sections_url = window.location.pathname;
          cart.setActiveElement(this.button);
        }

        const response = await fetch(`${window.routes.cart_add_url}.js`, {
          ...fetchConfig(),
          body: JSON.stringify(payload),
        });
        const result = await response.json();

        if (!response.ok) {
          const error = new Error(result.message || `Cart request failed with status ${response.status}`);
          error.customerMessage = result.description;
          publish(PUB_SUB_EVENTS.cartError, {
            source: 'curtain-configurator',
            productVariantId: lineItem.id,
            errors: result.description,
            message: result.message,
          });
          throw error;
        }

        if (!cart) {
          window.location.assign(window.routes.cart_url);
          return;
        }

        publish(PUB_SUB_EVENTS.cartUpdate, {
          source: 'curtain-configurator',
          productVariantId: lineItem.id,
          cartData: result,
        });
        cart.renderContents(result);
        cart.classList.remove('is-empty');
      }

      setLoading(loading) {
        this.loading = loading;
        this.button.classList.toggle('loading', loading);
        this.spinner.classList.toggle('hidden', !loading);
        this.button.setAttribute('aria-disabled', String(loading || this.selection.status !== 'ok'));
      }
    }
  );
}
