import { Component, Fragment, type ReactNode } from "react";
import { Banner, Button, VStack } from "@astryxdesign/core";

interface State {
  error: Error | null;
  resetKey: number;
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null, resetKey: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  override render(): ReactNode {
    if (!this.state.error) {
      return <Fragment key={this.state.resetKey}>{this.props.children}</Fragment>;
    }
    return (
      <VStack gap={4} padding={6}>
        <Banner
          status="error"
          role="alert"
          collapsible={false}
          title="Workspace UI encountered an unexpected error"
          description={this.state.error.message}
          endContent={
            <Button
              label="Try Again"
              variant="primary"
              size="sm"
              onClick={() =>
                this.setState((s) => ({ error: null, resetKey: s.resetKey + 1 }))
              }
            />
          }
        />
      </VStack>
    );
  }
}
